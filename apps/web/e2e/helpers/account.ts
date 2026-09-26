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
  // Timestamp plus randomness: a timestamp alone collides when two tests start inside the same
  // millisecond, which happens more often than it sounds.
  const unique = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  return {
    handle: `${prefix}${unique}`.slice(0, 30),
    email: `${prefix}${unique}@nexora.test`,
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
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  throw new Error(
    `No verification code for ${email} in ${API_LOG}. Is the API running and writing there? ` +
      'Start it with: cd backend/api && mvn spring-boot:run 2>&1 | tee /tmp/nexora-api.log',
  );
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
  await page.getByRole('button', { name: /sign in/i }).click();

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

export { readVerificationCode, API_URL };
