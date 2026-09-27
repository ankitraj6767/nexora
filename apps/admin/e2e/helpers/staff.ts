import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import type { Page } from '@playwright/test';

/**
 * Staff account setup for the console suite.
 *
 * <h2>Why this is more involved than the public app's helper</h2>
 * A usable console session needs three things a product account does not: a staff role, a second
 * factor, and a sign-in that actually presents the factor. Each has a reason it cannot be shortcut:
 *
 *   - **The role must come from the database.** Granting one over HTTP needs `admin:role:grant`, which
 *     only `ADMIN` holds, and `ADMIN` requires a passkey. So the first staff role in any deployment is
 *     an `INSERT` — which is the ordering the runbook prescribes, not a test-only shortcut.
 *   - **The factor must be real.** `AuthorizationInterceptor.checkStaffMfa` refuses a staff principal
 *     whose session carries no second factor, on every route. A test that skipped enrolment would be
 *     testing the refusal screen, not the console.
 *   - **TOTP has to be computed.** There is deliberately no endpoint that hands out a valid code, so
 *     the suite implements RFC 6238 below. Thirty lines, and the alternative would be a test-only OTP
 *     oracle that has to be disabled in production.
 */

const API_URL = process.env.NEXORA_API_URL ?? 'http://localhost:8080';
const API_LOG = process.env.NEXORA_API_LOG ?? '/tmp/nexora-api.log';

const CLIENT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Nexora-Platform': 'admin',
  'X-Nexora-App-Version': '0.1.0',
};

export interface StaffAccount {
  userId: string;
  handle: string;
  email: string;
  password: string;
  displayName: string;
  /** Base32 TOTP seed, present once `enrolTotp` has run. */
  totpSecret?: string;
}

// ---------------------------------------------------------------- infrastructure

/**
 * Runs SQL against the development database.
 *
 * Prefers a local `psql` and falls back to `docker exec`, mirroring `scripts/lib/nexora-lib.sh`. That
 * fallback is what makes the suite runnable both on a laptop with no Postgres client and in CI, where
 * the service container has a generated name and `psql` is installed on the runner.
 */
function sql(statement: string): string {
  const host = process.env.NEXORA_PG_HOST ?? 'localhost';
  const port = process.env.NEXORA_PG_PORT ?? process.env.POSTGRES_PORT ?? '55432';
  const user = process.env.NEXORA_PG_USER ?? 'nexora';
  const database = process.env.NEXORA_PG_DB ?? 'nexora';
  const password = process.env.NEXORA_PG_PASSWORD ?? 'nexora_local_only';
  const container = process.env.NEXORA_PG_CONTAINER ?? 'nexora-postgres';

  try {
    return execFileSync(
      'psql',
      ['-h', host, '-p', port, '-U', user, '-d', database, '-tAc', statement],
      {
        encoding: 'utf8',
        env: { ...process.env, PGPASSWORD: password },
        timeout: 15_000,
      },
    ).trim();
  } catch {
    // No local psql, or it could not connect. Fall through to the container.
  }

  return execFileSync(
    'docker',
    ['exec', '-i', container, 'psql', '-U', user, '-d', database, '-tAc', statement],
    { encoding: 'utf8', timeout: 20_000 },
  ).trim();
}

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
    // Best effort. A suite that cannot reach Redis fails its own assertions more clearly.
  }
}

/**
 * Clears the cached principal, so a freshly granted role applies immediately.
 *
 * Roles are cached for 30 seconds. Waiting it out would add half a minute per test; the API itself
 * invalidates this key on a role change made through the admin endpoints, and this is the equivalent
 * for a grant made directly in the database.
 */
function clearPrincipalCache(): void {
  const host = process.env.NEXORA_REDIS_HOST ?? 'localhost';
  const port = process.env.NEXORA_REDIS_PORT ?? '56379';
  try {
    execFileSync(
      'sh',
      [
        '-c',
        `redis-cli -h ${host} -p ${port} --scan --pattern 'nexora:v1:principal:*' | xargs -r redis-cli -h ${host} -p ${port} del`,
      ],
      { stdio: 'ignore', timeout: 10_000 },
    );
  } catch {
    // As above.
  }
}

// ---------------------------------------------------------------- TOTP

/** Base32 (RFC 4648, no padding) to bytes. The alphabet the server's `Totp.base32Encode` produces. */
function base32Decode(input: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = input.replace(/=+$/, '').toUpperCase().replace(/\s/g, '');

  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (const character of cleaned) {
    const index = alphabet.indexOf(character);
    if (index === -1) {
      throw new Error(`not base32: ${character}`);
    }
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(output);
}

/**
 * A TOTP code for a base32 seed. RFC 6238, HMAC-SHA1, 6 digits, 30-second step.
 *
 * Matches the server's `Totp` defaults. If those change — a different digit count or period — this
 * silently produces codes the server rejects, which would surface as a suite-wide authentication
 * failure; the parameters are therefore named rather than inlined.
 */
export function totpCode(base32Secret: string, atMillis = Date.now()): string {
  const digits = 6;
  const periodSeconds = 30;

  const counter = Math.floor(atMillis / 1000 / periodSeconds);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));

  const digest = createHmac('sha1', base32Decode(base32Secret)).update(buffer).digest();
  // Dynamic truncation: the low nibble of the last byte selects the offset.
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);

  return String(binary % 10 ** digits).padStart(digits, '0');
}

/**
 * The time steps already spent, per secret.
 *
 * The server refuses a code it has already accepted in the same 30-second step
 * (`TotpEntity.isReplayOfCurrentStep`), so that a code read over somebody's shoulder is useless for the
 * rest of its window. That control is the reason this map exists: confirming an enrolment and then
 * signing in a few seconds later are two uses, and without tracking the step the second one presents the
 * same six digits and is rejected — as `OTP_INVALID`, indistinguishable from a wrong code.
 */
const spentSteps = new Map<string, number>();

const TOTP_PERIOD_MS = 30_000;

/**
 * A code the server has not seen yet, waiting for the next step if necessary.
 *
 * Also refuses to hand out a code with under two seconds left in its window: that code is valid when
 * computed and expired by the time a login round trip finishes, which fails identically to a wrong code
 * and only under load.
 */
async function freshTotpCode(secret: string): Promise<string> {
  const spent = spentSteps.get(secret);

  let now = Date.now();
  let step = Math.floor(now / TOTP_PERIOD_MS);
  const remaining = (step + 1) * TOTP_PERIOD_MS - now;
  const tooLate = remaining < 2_000;

  if ((spent !== undefined && step <= spent) || tooLate) {
    const target = Math.max(step + 1, (spent ?? step) + 1);
    // A small margin past the boundary, so a clock difference of a few hundred milliseconds between
    // this process and the API cannot land the request back in the step being avoided.
    await new Promise((resolve) => setTimeout(resolve, target * TOTP_PERIOD_MS - now + 500));
    now = Date.now();
    step = Math.floor(now / TOTP_PERIOD_MS);
  }

  spentSteps.set(secret, step);
  return totpCode(secret, now);
}

// ---------------------------------------------------------------- accounts

function unique(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
}

async function readVerificationCode(email: string): Promise<string> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const log = readFileSync(API_LOG, 'utf8');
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
      // The log may not exist yet.
    }
    // With SMTP into Mailpit (scripts/run-api-providers.sh) nothing is written to the log.
    const mailed = /\b(\d{6})\b/.exec((await readMailpitText(email)) ?? '');
    if (mailed?.[1]) {
      return mailed[1];
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(
    `No verification code for ${email} in ${API_LOG} or Mailpit. Is the API running and writing there?`,
  );
}

const MAILPIT_URL = process.env.NEXORA_MAILPIT_URL ?? 'http://localhost:8025';

/** The newest message to `email` in Mailpit as plain text, or null (including when Mailpit is absent). */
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

async function call(
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {},
): Promise<{ status: number; json: unknown }> {
  const headers = { ...CLIENT_HEADERS };
  if (init.token) {
    headers.Authorization = `Bearer ${init.token}`;
  }
  const response = await fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

/** Creates a verified account and returns it with a live access token. */
export async function createAccount(
  prefix: string,
): Promise<{ account: StaffAccount; accessToken: string }> {
  clearRateLimits();

  const handle = unique(prefix).slice(0, 24);
  const account: StaffAccount = {
    userId: '',
    handle,
    email: `${handle}@nexora.test`,
    // Deliberately NOT derived from the handle. PasswordPolicy refuses a password containing the
    // handle or the email local-part (which is the handle here), and it compares them *folded* — so
    // even a digit-shifted variant is caught. A handle-derived password fails registration outright.
    password: `console-probe-${unique('p')}`,
    displayName: 'Console Probe',
  };

  const registration = await call('/api/v1/auth/register', {
    method: 'POST',
    body: {
      handle: account.handle,
      displayName: account.displayName,
      email: account.email,
      password: account.password,
      birthDate: '1989-02-19',
      region: 'IN',
      locale: 'en-IN',
      timezone: 'Asia/Kolkata',
    },
  });
  if (registration.status !== 202) {
    throw new Error(`register failed: ${registration.status} ${JSON.stringify(registration.json)}`);
  }

  const code = await readVerificationCode(account.email);
  const verification = await call('/api/v1/auth/verify-email', {
    method: 'POST',
    body: { email: account.email, code },
  });
  if (verification.status !== 200) {
    throw new Error(`verify failed: ${verification.status} ${JSON.stringify(verification.json)}`);
  }

  const accessToken = (verification.json as { accessToken?: string }).accessToken;
  if (!accessToken) {
    throw new Error('verification returned no access token');
  }

  account.userId = sql(`SELECT id FROM identity_user WHERE handle = '${account.handle}'`);
  if (account.userId.length !== 36) {
    throw new Error(`could not resolve the user id for ${account.handle}`);
  }

  return { account, accessToken };
}

/**
 * Enrols a TOTP factor and confirms it.
 *
 * Two steps on the server, and only the second one counts: an unconfirmed enrolment is an abandoned one
 * and must not make login demand a code the account cannot produce.
 */
export async function enrolTotp(account: StaffAccount, accessToken: string): Promise<string> {
  const begin = await call('/api/v1/auth/mfa/totp', { method: 'POST', token: accessToken });
  if (begin.status !== 200) {
    throw new Error(`TOTP enrolment failed: ${begin.status} ${JSON.stringify(begin.json)}`);
  }
  const secret = (begin.json as { secret?: string }).secret;
  if (!secret) {
    throw new Error('TOTP enrolment returned no secret');
  }

  const confirm = await call('/api/v1/auth/mfa/totp/confirm', {
    method: 'POST',
    token: accessToken,
    body: { code: await freshTotpCode(secret) },
  });
  if (confirm.status !== 200) {
    throw new Error(`TOTP confirmation failed: ${confirm.status} ${JSON.stringify(confirm.json)}`);
  }

  account.totpSecret = secret;
  return secret;
}

/** Grants a role directly. See the file comment for why this cannot go through the API. */
export function grantRole(account: StaffAccount, role: string): void {
  sql(
    `INSERT INTO identity_user_role (id, user_id, role, granted_at, granted_by)
     VALUES (gen_random_uuid(), '${account.userId}', '${role}', now(), '${account.userId}')
     ON CONFLICT DO NOTHING`,
  );
  clearPrincipalCache();
}

/**
 * Signs in through the console's own form, including the second-factor step.
 *
 * Through the UI rather than by injecting cookies, because the two-step staff sign-in is itself one of
 * the things worth testing — and because a cookie injected under the wrong name would pass silently
 * while proving nothing about the session the console actually issues.
 */
export async function signIn(page: Page, account: StaffAccount): Promise<void> {
  if (!account.totpSecret) {
    throw new Error('signIn needs a TOTP factor; call enrolTotp first');
  }

  clearRateLimits();
  await page.goto('/login');
  await page.getByLabel('Email or username', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: /continue/i }).click();

  // The second step. Waiting for the field rather than for a URL: both steps live at /login, so a URL
  // assertion would pass without the password step having succeeded.
  const codeField = page.getByLabel('Authentication code', { exact: true });
  await codeField.waitFor({ state: 'visible' });
  // `freshTotpCode` may wait out the step that enrolment already spent. See its comment.
  await codeField.fill(await freshTotpCode(account.totpSecret));
  await page.getByRole('button', { name: /^verify$/i }).click();

  // Asserting on the signed-in shell, not on the URL. `/` renders the factor-required screen for a
  // staff account whose session is short of a factor, and that screen is also at `/` — so a URL check
  // would pass for exactly the failure this helper exists to avoid.
  await page.getByRole('button', { name: /sign out/i }).waitFor({ state: 'visible' });
}

/** Signs in with the password only, stopping at whatever the console shows next. */
export async function signInPasswordOnly(page: Page, account: StaffAccount): Promise<void> {
  clearRateLimits();
  await page.goto('/login');
  await page.getByLabel('Email or username', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: /continue/i }).click();
}

export { API_URL, sql };
