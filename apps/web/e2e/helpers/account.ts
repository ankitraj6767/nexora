import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { Page } from '@playwright/test';

/**
 * Account setup for the E2E suite.
 *
 * <h2>Why the tests read the API's log</h2>
 * Email verification needs the six-digit code, and there is no mail provider in local or CI — the
 * server writes the message to its log through `LoggingMailSender`. Reading that log is how the
 * shell smoke suites already do it, and it is honest: the test consumes the code the same way a
 * developer would.
 *
 * The alternative would be a test-only endpoint that hands out codes. That is a far worse idea. It
 * would be an unauthenticated OTP oracle that has to be *disabled* in production, and "the flag was
 * wrong in one environment" is how those become incidents.
 */

const API_URL = process.env.NEXORA_API_URL ?? 'http://localhost:8080';
const API_LOG = process.env.NEXORA_API_LOG ?? '/tmp/nexora-api.log';

const CLIENT_HEADERS = {
  'Content-Type': 'application/json',
  'X-Nexora-Platform': 'web',
  'X-Nexora-App-Version': '0.1.0',
};

export interface TestAccount {
  handle: string;
  email: string;
  password: string;
  displayName: string;
}

/**
 * Clears every rate-limit bucket.
 *
 * The suite registers accounts in seconds, which no real user does and which the fail-closed signup
 * limiter exists to refuse. Clearing is scoped to the `nexora:v1:rl:*` prefix so it cannot touch a
 * session or a cached principal.
 *
 * Best-effort: a suite that cannot reach Redis will fail its own assertions with a clearer message
 * than this could produce.
 */
export function clearRateLimits(): void {
  const host = process.env.NEXORA_REDIS_HOST ?? 'localhost';
  const port = process.env.NEXORA_REDIS_PORT ?? '56379';
  try {
    execFileSync(
      'sh',
      [
        '-c',
        `redis-cli -h ${host} -p ${port} --scan --pattern 'nexora:v1:rl:*' | xargs -r redis-cli -h ${host} -p ${port} del`,
      ],
      { stdio: 'ignore', timeout: 10_000 },
    );
  } catch {
    // No redis-cli, or Redis unreachable. Deliberately silent.
  }
}

/** A unique identity per test, so runs never collide on a taken handle. */
export function uniqueAccount(prefix: string): TestAccount {
  // Keep the entire random suffix while respecting the API's 24-character limit.
  // Test authors may use descriptive prefixes that would otherwise fail signup first.
  if (!/^[a-z0-9]+$/.test(prefix)) {
    throw new Error('Expected an alphanumeric lowercase test account prefix.');
  }
  const unique = randomBytes(6).toString('hex');
  const handle = prefix.slice(0, 24 - unique.length) + unique;
  return {
    handle,
    email: `${handle}@nexora.test`,
    password: `e2e-playwright-${unique}`,
    displayName: 'Playwright Probe',
  };
}

/**
 * The newest verification code in the API log.
 *
 * Polls, because the log write races the HTTP response the browser already received. Taking the
 * last match rather than the first matters when several accounts were created in one run.
 */
async function readVerificationCode(email: string): Promise<string> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const log = readFileSync(API_LOG, 'utf8');
      // Scope to this address's mail block, so a concurrent registration cannot hand over its code.
      const blocks = log.split('MAIL (log provider)');
      for (const block of blocks.reverse()) {
        if (block.includes(email)) {
          const match = /code = (\d{6})/.exec(block);
          if (match?.[1]) {
            return match[1];
          }
        }
      }
    } catch {
      // The log may not exist yet on the first attempt.
    }
    // With a real mail provider (scripts/run-api-providers.sh sends SMTP into Mailpit) nothing is
    // written to the log, so the code is read from the delivered message instead.
    const mailed = /\b(\d{6})\b/.exec((await readMailpitText(email)) ?? '');
    if (mailed?.[1]) {
      return mailed[1];
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  throw new Error(
    `No verification code for ${email} in ${API_LOG} or Mailpit. Is the API running and writing there? ` +
      'Start it with: bash scripts/run-api.sh 2>&1 | tee /tmp/nexora-api.log',
  );
}

const MAILPIT_URL = process.env.NEXORA_MAILPIT_URL ?? 'http://localhost:8025';

/**
 * The plain-text body of the newest message to `email` in Mailpit, or null when there is none (or no
 * Mailpit at all, which is the normal case in `log` mail mode).
 */
async function readMailpitText(email: string): Promise<string | null> {
  try {
    const query = encodeURIComponent(`to:"${email}"`);
    const found = (await (
      await fetch(`${MAILPIT_URL}/api/v1/search?query=${query}&limit=1`, {
        signal: AbortSignal.timeout(2000),
      })
    ).json()) as { messages?: { ID: string }[] };
    const id = found.messages?.[0]?.ID;
    if (!id) {
      return null;
    }
    const message = (await (
      await fetch(`${MAILPIT_URL}/api/v1/message/${id}`, { signal: AbortSignal.timeout(2000) })
    ).json()) as { Text?: string };
    return message.Text ?? null;
  } catch {
    return null;
  }
}

/**
 * Creates a verified account by calling the API directly.
 *
 * Used by tests whose subject is not registration. Driving the sign-up form for every test would
 * make each one depend on the registration UI, so a broken register page would fail the entire
 * suite and obscure which behaviour actually regressed.
 */
export async function createVerifiedAccount(prefix: string): Promise<TestAccount> {
  const account = uniqueAccount(prefix);
  clearRateLimits();

  const registration = await fetch(`${API_URL}/api/v1/auth/register`, {
    method: 'POST',
    headers: CLIENT_HEADERS,
    body: JSON.stringify({
      handle: account.handle,
      displayName: account.displayName,
      email: account.email,
      password: account.password,
      birthDate: '1989-02-19',
      region: 'IN',
      locale: 'en-IN',
      timezone: 'Asia/Kolkata',
    }),
  });

  if (registration.status !== 202) {
    throw new Error(`Registration failed: ${registration.status} ${await registration.text()}`);
  }

  const code = await readVerificationCode(account.email);

  const verification = await fetch(`${API_URL}/api/v1/auth/verify-email`, {
    method: 'POST',
    headers: CLIENT_HEADERS,
    body: JSON.stringify({ email: account.email, code }),
  });

  if (!verification.ok) {
    throw new Error(`Verification failed: ${verification.status} ${await verification.text()}`);
  }

  return account;
}

/** Signs in through the real form, so the session is established the way a user establishes it. */
export async function signIn(page: Page, account: TestAccount): Promise<void> {
  clearRateLimits();
  await page.goto('/login');
  // `exact` on every label: getByLabel matches substrings, so 'Name' would also match 'Username'
  // and 'Password' would match 'Password' plus any 'Confirm password' added later. A strict-mode
  // violation is the good outcome there — it fails loudly — but only if the intent is exact.
  await page.getByLabel('Email or username', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();

  await page.waitForURL('**/feed');

  /*
   * Waiting for the URL is not enough, and relying on it alone hid a real bug across the whole
   * suite.
   *
   * The sign-in action redirects to /feed, and /feed redirects to /login when there is no valid
   * session. `waitForURL('**\/feed')` matches the first of those two navigations, so a completely
   * broken session still satisfied it — every test then failed later, somewhere unrelated, looking
   * like a dozen independent UI faults instead of one bad response shape.
   *
   * Asserting on something only the signed-in shell renders means this helper fails at the point
   * where the session actually broke.
   */
  await page.getByRole('button', { name: /sign out/i }).waitFor({ state: 'visible' });
}

/** Registration through the UI, for the test whose subject *is* registration. */
export async function registerThroughUi(page: Page, account: TestAccount): Promise<void> {
  clearRateLimits();
  await page.goto('/register');
  await page.getByLabel('Name', { exact: true }).fill(account.displayName);
  await page.getByLabel('Username', { exact: true }).fill(account.handle);
  await page.getByLabel('Email', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByLabel('Date of birth', { exact: true }).fill('1989-02-19');
  // Chosen explicitly rather than trusting the Accept-Language guess, which differs between projects.
  await page.getByLabel('Country', { exact: true }).selectOption('IN');
  await page.getByRole('button', { name: /create account/i }).click();
}

/**
 * The newest texted code for a number: from the `log` SMS provider's block in the API log, or from the
 * Twilio stand-in (`scripts/dev/mock-push-provider.py`) when the API runs in provider mode.
 */
async function readSmsCode(number: string, template: string): Promise<string> {
  const mock = process.env.NEXORA_MOCK_PUSH_URL ?? 'http://127.0.0.1:18090';
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const blocks = readFileSync(API_LOG, 'utf8').split('SMS (log provider)').reverse();
      for (const block of blocks) {
        if (block.includes(`to       : ${number}`) && block.includes(template)) {
          const match = /code = (\d{6})/.exec(block);
          if (match?.[1]) {
            return match[1];
          }
        }
      }
    } catch {
      // No log yet.
    }
    try {
      const sent = (await (
        await fetch(`${mock}/requests`, { signal: AbortSignal.timeout(2000) })
      ).json()) as { form?: { To?: string; Body?: string } }[];
      // The English templates differ in one phrase, which tells a sign-in text from an add-number one.
      const marker = template === 'auth.phone-sign-in' ? 'sign-in code' : 'to add this number';
      const texts = sent.filter(
        (entry) => entry.form?.To === number && (entry.form.Body ?? '').includes(marker),
      );
      const match = /\b(\d{6})\b/.exec(texts.at(-1)?.form?.Body ?? '');
      if (match?.[1]) {
        return match[1];
      }
    } catch {
      // No mock running, which is normal in log mode.
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`No ${template} text for ${number} in ${API_LOG} or the mock provider`);
}

/** A number unique to this run, inside the default allowed prefix (+91) and a range nobody subscribes to. */
function uniquePhone(): string {
  const digits = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-9);
  return `+917${digits}`;
}

export { readVerificationCode, readMailpitText, readSmsCode, uniquePhone, API_URL };
