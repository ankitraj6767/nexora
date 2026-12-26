import { readFileSync } from 'node:fs';
import {
  isLocalFixtureHttpOrigin,
  openConsoleFixture,
} from '../../../../scripts/e2e-console-fixture';
import type { Page } from '@playwright/test';

/**
 * Account setup for the Creator Studio suite, against the real API.
 *
 * The same shape as `apps/admin/e2e/helpers/staff.ts`, minus the second factor: a creator account is not forced
 * to hold one. Two steps cannot go through HTTP and are done the way the admin suite does them:
 *
 *   - **The CREATOR role comes from the database.** Granting it over HTTP needs `admin:role:grant`, which only a
 *     passkey-holding `ADMIN` has.
 *   - **The verification code is read from the API's mail log** (or Mailpit), because there is deliberately no
 *     endpoint that hands one out.
 */

const API_URL = process.env.NEXORA_API_URL ?? 'http://localhost:8080';
const API_LOG = process.env.NEXORA_API_LOG ?? '/tmp/nexora-api.log';
const MAILPIT_URL = process.env.NEXORA_MAILPIT_URL ?? 'http://localhost:8025';

const CLIENT_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Nexora-Platform': 'creator',
  'X-Nexora-App-Version': '0.1.0',
};

export interface CreatorAccount {
  userId: string;
  handle: string;
  email: string;
  password: string;
  displayName: string;
  accessToken: string;
}

// ---------------------------------------------------------------- infrastructure

let fixture: ReturnType<typeof openConsoleFixture> | undefined;
const freshAccountIds = new Set<string>();
const FIXTURE_UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function consoleFixture() {
  const result = (fixture ??= openConsoleFixture(process.env, API_URL));
  result.assertTarget();
  return result;
}

/** SQL may execute only in the pinned disposable test database. */
function sql(statement: string): string {
  return consoleFixture().sql(statement);
}

export function clearRateLimits(): void {
  consoleFixture().clearRateLimits();
}

function clearPrincipalCache(userId: string): void {
  if (!freshAccountIds.has(userId)) throw new Error('Expected a freshly created synthetic account');
  consoleFixture().clearPrincipal(userId);
}

function unique(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
}

async function readMailpitText(email: string): Promise<string | null> {
  consoleFixture();
  if (!isLocalFixtureHttpOrigin(MAILPIT_URL))
    throw new Error('Mailpit fixture must be loopback HTTP');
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

async function readVerificationCode(email: string): Promise<string> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      const blocks = readFileSync(API_LOG, 'utf8').split('MAIL (log provider)');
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
    const mailed = /\b(\d{6})\b/.exec((await readMailpitText(email)) ?? '');
    if (mailed?.[1]) {
      return mailed[1];
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(
    `No verification code for ${email} in ${API_LOG} or Mailpit. Is the API running?`,
  );
}

/** A call to the API as an account, for arranging state the test then observes through the studio. */
export async function call(
  path: string,
  init: { method?: string; body?: unknown; token?: string } = {},
): Promise<{ status: number; json: unknown }> {
  consoleFixture();
  const headers = { ...CLIENT_HEADERS };
  if (init.token) {
    headers.Authorization = `Bearer ${init.token}`;
  }
  const response = await fetch(`${API_URL}${path}`, {
    method: init.method ?? 'GET',
    redirect: 'error',
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const text = await response.text();
  return { status: response.status, json: text ? (JSON.parse(text) as unknown) : null };
}

// ---------------------------------------------------------------- accounts

/** Registers and verifies an account, returning it with a live access token. */
export async function createAccount(prefix: string): Promise<CreatorAccount> {
  clearRateLimits();
  if (!/^[a-z0-9]+$/.test(prefix)) throw new Error('Expected a lowercase synthetic fixture prefix');
  const handle = unique(prefix).slice(0, 24);
  const account: CreatorAccount = {
    userId: '',
    handle,
    email: `${handle}@nexora.test`,
    // Not derived from the handle: PasswordPolicy refuses a password containing it, compared folded.
    password: `studio-probe-${unique('p')}`,
    displayName: 'Studio Probe',
    accessToken: '',
  };
  const registration = await call('/api/v1/auth/register', {
    method: 'POST',
    body: {
      handle: account.handle,
      displayName: account.displayName,
      email: account.email,
      password: account.password,
      birthDate: '1990-05-14',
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
  account.accessToken = accessToken;
  account.userId = sql(`SELECT id FROM identity_user WHERE handle = '${account.handle}'`);
  if (!FIXTURE_UUID.test(account.userId)) {
    throw new Error(`could not resolve the user id for ${account.handle}`);
  }
  freshAccountIds.add(account.userId);
  return account;
}

/** An account holding the CREATOR role, which unlocks creator insights, scheduling and pages. */
export async function createCreator(prefix: string): Promise<CreatorAccount> {
  const account = await createAccount(prefix);
  sql(
    `INSERT INTO identity_user_role (id, user_id, role, granted_at, granted_by)
     VALUES (gen_random_uuid(), '${account.userId}', 'CREATOR', now(), '${account.userId}')
     ON CONFLICT DO NOTHING`,
  );
  clearPrincipalCache(account.userId);
  return account;
}

/**
 * Signs in through the studio's own form. Through the UI rather than by injecting cookies, so the session under
 * test is the one the studio actually issues.
 */
export async function signIn(page: Page, account: CreatorAccount): Promise<void> {
  clearRateLimits();
  await page.goto('/login');
  await page.getByLabel('Email or username', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: /continue/i }).click();
  // The signed-in shell, not a URL: `/login` redirects to `/` only after the API accepted the session.
  await page.getByRole('button', { name: /sign out/i }).waitFor({ state: 'visible' });
}
