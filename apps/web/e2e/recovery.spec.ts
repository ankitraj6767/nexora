import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import {
  API_URL,
  clearRateLimits,
  createVerifiedAccount,
  readMailpitText,
  signIn,
  type TestAccount,
} from './helpers/account';
import { parseProvisioningUri, totp, type TotpParameters } from './helpers/totp';

/**
 * Account recovery and the second factor, through the web app.
 *
 * Every screen here existed on the API and not in the browser until recently: `/forgot-password` was
 * linked from the sign-in page and 404'd, the reset link in the email pointed at a route that did not
 * exist, and an account with an authenticator app could not sign in on the web at all. These tests are
 * the proof that each of those paths now reaches the end.
 */

const API_LOG = process.env.NEXORA_API_LOG ?? '/tmp/nexora-api.log';
const HEADERS = {
  'Content-Type': 'application/json',
  'X-Nexora-Platform': 'web',
  'X-Nexora-App-Version': '0.1.0',
};

/** The newest reset token mailed to `email`, read from the log mail provider's output. */
async function readResetToken(email: string): Promise<string> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const blocks = readFileSync(API_LOG, 'utf8').split('MAIL (log provider)').reverse();
      for (const block of blocks) {
        if (block.includes(email)) {
          const match = /reset-password\?token=([^\s&]+)/.exec(block);
          if (match?.[1]) {
            return decodeURIComponent(match[1]);
          }
        }
      }
    } catch {
      // The log may not exist on the first attempt.
    }
    // SMTP into Mailpit (scripts/run-api-providers.sh) writes nothing to the log.
    const mailed = /reset-password\?token=([^\s&)\]]+)/.exec((await readMailpitText(email)) ?? '');
    if (mailed?.[1]) {
      return decodeURIComponent(mailed[1]);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`No reset link for ${email} in ${API_LOG} or Mailpit`);
}

async function apiToken(account: TestAccount): Promise<string> {
  clearRateLimits();
  const response = await fetch(`${API_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: HEADERS,
    body: JSON.stringify({ identifier: account.email, password: account.password }),
  });
  const body = (await response.json()) as { tokens?: { accessToken?: string } };
  const token = body.tokens?.accessToken;
  if (!token) {
    throw new Error(`login did not return a token: ${JSON.stringify(body)}`);
  }
  return token;
}

/** Enrols TOTP through the API and returns what an authenticator app would hold, plus the codes. */
async function enrolTotp(
  account: TestAccount,
): Promise<{ parameters: TotpParameters; recoveryCodes: string[]; enrolledAt: number }> {
  const token = await apiToken(account);
  const auth = { ...HEADERS, Authorization: `Bearer ${token}` };

  const begun = await fetch(`${API_URL}/api/v1/auth/mfa/totp`, { method: 'POST', headers: auth });
  expect(begun.status, 'TOTP enrolment should start').toBe(200);
  const { provisioningUri } = (await begun.json()) as { provisioningUri: string };
  const parameters = parseProvisioningUri(provisioningUri);

  const enrolledAt = Date.now();
  const confirmed = await fetch(`${API_URL}/api/v1/auth/mfa/totp/confirm`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ code: totp(parameters, enrolledAt) }),
  });
  expect(confirmed.status, 'TOTP enrolment should confirm').toBe(200);
  const { codes } = (await confirmed.json()) as { codes: string[] };
  return { parameters, recoveryCodes: codes, enrolledAt };
}

/** Waits until the TOTP window has moved on, so the next code is not a replay of the enrolment one. */
async function nextWindow(parameters: TotpParameters, since: number): Promise<void> {
  const current = Math.floor(since / 1000 / parameters.period);
  while (Math.floor(Date.now() / 1000 / parameters.period) === current) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * The form's own error region. Next.js renders a `role="alert"` route announcer after a client-side
 * navigation, so a bare `getByRole('alert')` matches two elements once the user has navigated.
 */
function formAlert(page: import('@playwright/test').Page) {
  return page.locator('form [role="alert"], main [role="alert"]').first();
}

async function submitPassword(
  page: import('@playwright/test').Page,
  account: TestAccount,
  password = account.password,
) {
  clearRateLimits();
  await page.goto('/login');
  await page.getByLabel('Email or username', { exact: true }).fill(account.email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test.describe('account recovery', () => {
  test('the "forgot your password" link leads to a working reset', async ({ page }) => {
    const account = await createVerifiedAccount('e2ereset');
    clearRateLimits();

    await page.goto('/login');
    await page.getByRole('link', { name: /forgot your password/i }).click();
    await expect(page).toHaveURL(/\/forgot-password$/);

    await page.getByLabel('Email', { exact: true }).fill(account.email);
    await page.getByRole('button', { name: /send reset link/i }).click();
    // The same notice for a known and an unknown address — the anti-enumeration control, surviving the UI.
    await expect(page.getByRole('status')).toContainText(/if an account uses that address/i);

    const token = await readResetToken(account.email);
    const newPassword = `${account.password}-renewed`;

    await page.goto(`/reset-password?token=${encodeURIComponent(token)}`);
    await page.getByLabel('New password', { exact: true }).fill(newPassword);
    await page.getByLabel('Confirm new password', { exact: true }).fill(newPassword);
    await page.getByRole('button', { name: /save new password/i }).click();

    await page.waitForURL('**/login?reset=1');
    await expect(page.getByRole('status')).toContainText(/every device was signed out/i);

    // The old password no longer works, and the new one does.
    await submitPassword(page, account);
    await expect(formAlert(page)).toBeVisible();
    await signIn(page, { ...account, password: newPassword });
  });

  test('an unknown address gets the same notice', async ({ page }) => {
    clearRateLimits();
    await page.goto('/forgot-password');
    await page.getByLabel('Email', { exact: true }).fill(`nobody-${Date.now()}@nexora.test`);
    await page.getByRole('button', { name: /send reset link/i }).click();
    await expect(page.getByRole('status')).toContainText(/if an account uses that address/i);
  });

  test('mismatched new passwords are caught before the token is spent', async ({ page }) => {
    await page.goto('/reset-password?token=not-a-real-token');
    await page.getByLabel('New password', { exact: true }).fill('a-perfectly-fine-password');
    await page.getByLabel('Confirm new password', { exact: true }).fill('a-different-password!');
    await page.getByRole('button', { name: /save new password/i }).click();
    await expect(formAlert(page)).toContainText(/do not match/i);
  });

  test('a reset link without a token explains itself', async ({ page }) => {
    await page.goto('/reset-password');
    await expect(page.getByRole('heading', { name: /incomplete/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /request a new link/i })).toBeVisible();
  });
});

test.describe('two-step sign-in', () => {
  test('an account with an authenticator app signs in with a code', async ({ page, context }) => {
    test.setTimeout(120_000);
    const account = await createVerifiedAccount('e2emfa');
    const { parameters, enrolledAt } = await enrolTotp(account);

    await submitPassword(page, account);
    await page.waitForURL('**/login/mfa');
    await expect(page.getByRole('heading', { name: /confirm it’s you/i })).toBeVisible();

    // The ticket is a credential for five minutes. It must not be readable by page script.
    const ticket = (await context.cookies()).find((cookie) => cookie.name === 'nx_mfa');
    expect(ticket?.httpOnly, 'the MFA ticket cookie must be httpOnly').toBe(true);
    expect(await page.evaluate(() => document.cookie)).not.toContain('nx_mfa');

    // A wrong code keeps the step open rather than sending the user back to their password.
    await page.getByLabel('Authenticator or recovery code', { exact: true }).fill('000000');
    await page.getByRole('button', { name: /^continue$/i }).click();
    await expect(formAlert(page)).toBeVisible();
    await expect(page).toHaveURL(/\/login\/mfa$/);

    await nextWindow(parameters, enrolledAt);
    await page.getByLabel('Authenticator or recovery code', { exact: true }).fill(totp(parameters));
    await page.getByRole('button', { name: /^continue$/i }).click();

    await page.waitForURL('**/feed');
    await page.getByRole('button', { name: /sign out/i }).waitFor({ state: 'visible' });
    expect((await context.cookies()).find((cookie) => cookie.name === 'nx_mfa')).toBeUndefined();
  });

  test('a recovery code works in the same box', async ({ page }) => {
    const account = await createVerifiedAccount('e2erec');
    const { recoveryCodes } = await enrolTotp(account);
    expect(recoveryCodes.length).toBeGreaterThan(0);

    await submitPassword(page, account);
    await page.waitForURL('**/login/mfa');
    await page
      .getByLabel('Authenticator or recovery code', { exact: true })
      .fill(recoveryCodes[0] ?? '');
    await page.getByRole('button', { name: /^continue$/i }).click();
    await page.waitForURL('**/feed');
  });

  test('the second step cannot be reached without the first', async ({ page }) => {
    await page.goto('/login/mfa');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('"use a different account" abandons the step', async ({ page, context }) => {
    const account = await createVerifiedAccount('e2emfacancel');
    await enrolTotp(account);

    await submitPassword(page, account);
    await page.waitForURL('**/login/mfa');
    await page.getByRole('button', { name: /use a different account/i }).click();
    await page.waitForURL(/\/login$/);
    expect((await context.cookies()).find((cookie) => cookie.name === 'nx_mfa')).toBeUndefined();
  });
});

test.describe('email verification', () => {
  test('a new code can be requested from the verification screen', async ({ page }) => {
    clearRateLimits();
    await page.goto(`/verify?email=${encodeURIComponent(`pending-${Date.now()}@nexora.test`)}`);
    await page.getByRole('button', { name: /send a new code/i }).click();
    await expect(page.getByRole('status')).toContainText(/new code is on its way/i);
  });
});
