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

const RATE_LIMIT_PREFIX = 'nexora:v1:rl:';
const FIXTURE_REDIS_BATCH = 100;
const FIXTURE_REDIS_MAX_KEYS = 10_000;
const FIXTURE_REDIS_TIMEOUT_MS = 10_000;

type FixtureRedisTarget = { host: string; port: string };
type FixtureRedisCommand = (args: string[], timeoutMs: number, readOutput: boolean) => string;

/** Synthetic mail/SMS receivers are local HTTP fixtures, never a live provider. */
function localFixtureOrigin(value: string): boolean {
  const match = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})$/.exec(value);
  return match?.[1] !== undefined && Number(match[1]) <= 65_535;
}

/** The deployed critical suite is read-only. Synthetic mutations belong only to the local stack. */
export function syntheticFixtureTarget(
  env: NodeJS.ProcessEnv,
  actualApiUrl = env.NEXORA_API_URL ?? 'http://localhost:8080',
): FixtureRedisTarget {
  const host = env.NEXORA_REDIS_HOST ?? 'localhost';
  const port = env.NEXORA_REDIS_PORT ?? '56379';
  const configuredApi = env.NEXORA_API_URL ?? 'http://localhost:8080';
  const localApi = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):8080$/;
  if (
    env.PLAYWRIGHT_BASE_URL ||
    configuredApi !== actualApiUrl ||
    !localApi.test(actualApiUrl) ||
    (env.NEXORA_MAILPIT_URL !== undefined && !localFixtureOrigin(env.NEXORA_MAILPIT_URL)) ||
    (env.NEXORA_MOCK_PUSH_URL !== undefined && !localFixtureOrigin(env.NEXORA_MOCK_PUSH_URL)) ||
    !['localhost', '127.0.0.1', '::1'].includes(host)
  ) {
    throw new Error('Synthetic account fixtures require the isolated loopback development stack');
  }
  if (env.GITHUB_ACTIONS === 'true') {
    // Browser workflow installs a redis-cli shim which targets this exact job-owned service.
    if (
      actualApiUrl !== 'http://localhost:8080' ||
      host !== 'localhost' ||
      port !== '6379' ||
      !/^[a-f0-9]{64}$/.test(env.NEXORA_REDIS_CONTAINER ?? '') ||
      env.SPRING_DATASOURCE_URL !== 'jdbc:postgresql://localhost:5432/nexora' ||
      env.SPRING_DATASOURCE_USERNAME !== 'nexora' ||
      env.SPRING_DATASOURCE_PASSWORD !== 'nexora_ci_only'
    ) {
      throw new Error('Synthetic account fixtures require the disposable GitHub service identity');
    }
  } else if (port !== '56379') {
    // scripts/run-api.sh publishes the local development Redis on this dedicated port.
    // A generic local 6379 (or a tunnel) is not sufficient evidence of disposable data.
    throw new Error(
      'Synthetic account fixtures require the dedicated local development Redis port',
    );
  }
  return { host, port };
}

/** Validate the complete scan before deleting any returned key. Never pass output through a shell. */
export function fixtureRateLimitKeys(raw: string): string[] {
  if (!raw) return [];
  const lines = raw.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (
    lines.length > FIXTURE_REDIS_MAX_KEYS ||
    lines.some(
      (key) =>
        !key.startsWith(RATE_LIMIT_PREFIX) ||
        key.length <= RATE_LIMIT_PREFIX.length ||
        key.length > 1024 ||
        /\s/u.test(key) ||
        Array.from(key).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127),
    )
  ) {
    throw new Error('Synthetic rate-limit scan returned an invalid fixture key');
  }
  return [...new Set(lines)];
}

/** The command argument is injected only by offline fixture tests; normal callers use the wrapper. */
export function clearSyntheticFixtureRateLimits(
  env: NodeJS.ProcessEnv,
  actualApiUrl: string,
  command: FixtureRedisCommand,
): void {
  // A wrong target is a hard failure, before even the read-only scan. Missing local Redis is still
  // best effort, as before; the actual application assertions will explain a limiter failure.
  const { host, port } = syntheticFixtureTarget(env, actualApiUrl);
  const base = ['-h', host, '-p', port];
  const deadline = performance.now() + FIXTURE_REDIS_TIMEOUT_MS;
  let raw: string;
  try {
    raw = command(
      [...base, '--raw', '--scan', '--pattern', RATE_LIMIT_PREFIX + '*'],
      FIXTURE_REDIS_TIMEOUT_MS,
      true,
    );
  } catch {
    return;
  }
  const keys = fixtureRateLimitKeys(raw);
  for (let offset = 0; offset < keys.length; offset += FIXTURE_REDIS_BATCH) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) return;
    try {
      command(
        [...base, 'del', ...keys.slice(offset, offset + FIXTURE_REDIS_BATCH)],
        remaining,
        false,
      );
    } catch {
      return;
    }
  }
}

/** Clears only limiter buckets for the synthetic test stack, never sessions or cached principals. */
export function clearRateLimits(): void {
  clearSyntheticFixtureRateLimits(process.env, API_URL, (args, timeout, readOutput) => {
    if (readOutput) {
      return execFileSync('redis-cli', args, {
        encoding: 'utf8',
        timeout,
        maxBuffer: 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    }
    execFileSync('redis-cli', args, { stdio: 'ignore', timeout });
    return '';
  });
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
  if (!localFixtureOrigin(MAILPIT_URL)) throw new Error('Mailpit fixture must be loopback HTTP');
  try {
    const query = encodeURIComponent(`to:"${email}"`);
    const found = (await (
      await fetch(`${MAILPIT_URL}/api/v1/search?query=${query}&limit=1`, {
        signal: AbortSignal.timeout(2000),
        redirect: 'error',
      })
    ).json()) as { messages?: { ID: string }[] };
    const id = found.messages?.[0]?.ID;
    if (!id) {
      return null;
    }
    const message = (await (
      await fetch(`${MAILPIT_URL}/api/v1/message/${id}`, {
        signal: AbortSignal.timeout(2000),
        redirect: 'error',
      })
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
    redirect: 'error',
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
    redirect: 'error',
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
  if (!localFixtureOrigin(mock)) throw new Error('SMS fixture must be loopback HTTP');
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
