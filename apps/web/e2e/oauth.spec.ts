import { test, expect } from '@playwright/test';
import { API_URL, clearRateLimits, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';

/**
 * Google and Apple sign-in through the web app, against `scripts/dev/mock-oauth-provider.py` (the API must be
 * booted with `scripts/run-api-providers.sh`). The mock's consent page stands in for the provider's; everything on
 * our side — state and PKCE, the nonce, Apple's cross-site form_post, the signup form — is the real code.
 *
 * Skipped when the API reports neither provider configured, because then the buttons are correctly absent.
 */

function uniqueEmail(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}@gmail.test`;
}

async function consent(page: import('@playwright/test').Page, email: string, name?: string) {
  await expect(page.getByRole('heading', { name: /mock (google|apple) sign-in/i })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  if (name) {
    await page.getByLabel('Name').fill(name);
  }
  await page.getByRole('button', { name: 'Continue' }).click();
}

test.describe('oauth', () => {
  test.beforeAll(async () => {
    const config = (await (await fetch(`${API_URL}/api/v1/meta/config`)).json()) as {
      capabilities?: { googleSignIn?: boolean; appleSignIn?: boolean };
    };
    const configured = config.capabilities?.googleSignIn && config.capabilities.appleSignIn;
    // Hosted CI starts the disposable OAuth mock; a missing capability is a failed gate.
    if (process.env.CI === 'true') {
      expect(configured, 'Both synthetic OAuth providers must be configured in CI').toBe(true);
    }
    test.skip(!configured, 'Google and Apple are not configured on this API');
  });

  test('sign up with Google, then sign in with it again', async ({ page, context }) => {
    test.setTimeout(90_000);
    const email = uniqueEmail('e2egoogle');
    const handle = `g${Date.now().toString(36)}`.slice(0, 20);
    clearRateLimits();

    await page.goto('/register');
    await page.getByRole('link', { name: /continue with google/i }).click();
    await consent(page, email);

    await expect(
      page.getByRole('heading', { name: /finish creating your account/i }),
    ).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();
    await page.getByLabel('Name', { exact: true }).fill('Google Person');
    await page.getByLabel('Username', { exact: true }).fill(handle);
    await page.getByLabel('Country', { exact: true }).selectOption('IN');
    await page.getByLabel('Date of birth', { exact: true }).fill('1990-04-05');
    await page.getByRole('button', { name: /create account/i }).click();
    await page.waitForURL('**/onboarding');
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible();

    await page.goto('/onboarding/done');
    await page.getByRole('button', { name: 'Go to your feed', exact: true }).click();
    await page.waitForURL('**/feed');

    // Signed out, the same Google account signs straight back in.
    await context.clearCookies();
    clearRateLimits();
    await page.goto('/login');
    await page.getByRole('link', { name: /continue with google/i }).click();
    await consent(page, email);
    await page.waitForURL('**/feed');
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible();
  });

  test('Apple returns by form_post and still lands on the signup form', async ({ page }) => {
    test.setTimeout(60_000);
    clearRateLimits();
    await page.goto('/login');
    await page.getByRole('link', { name: /continue with apple/i }).click();
    await consent(page, uniqueEmail('e2eapple'), 'Apple Person');
    await expect(
      page.getByRole('heading', { name: /finish creating your account/i }),
    ).toBeVisible();
    // Apple sends the name once, outside the token; it is carried through to the form.
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Apple Person');
  });

  test('an email that already has an account is never linked silently', async ({ page }) => {
    const account = await createVerifiedAccount('e2eolink');
    clearRateLimits();
    await page.goto('/login');
    await page.getByRole('link', { name: /continue with google/i }).click();
    await consent(page, account.email);
    await expect(page).toHaveURL(/\/login\?oauth=OAUTH_LINK_REQUIRED/);
    await expect(page.locator('main').getByRole('alert').first()).toContainText(
      /already uses that email/i,
    );
  });

  test('connect Google from Security settings, then sign in with it', async ({ page, context }) => {
    test.setTimeout(90_000);
    const account = await createVerifiedAccount('e2eoconn');
    await signIn(page, account);
    await page.goto('/settings/security');

    const panel = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: /connected accounts/i }) });
    await panel
      .getByRole('listitem')
      .filter({ hasText: 'Google' })
      .getByRole('button', { name: 'Connect' })
      .click();
    await panel.getByLabel('Current password', { exact: true }).fill(account.password);
    await panel.getByRole('button', { name: /continue to google/i }).click();
    await consent(page, account.email);

    await expect(page).toHaveURL(/\/settings\/security\?connected=google/);
    await expect(panel.getByRole('status')).toContainText(/google is connected/i);
    await expect(panel.getByTestId('connected-google')).toContainText(account.email);

    await context.clearCookies();
    clearRateLimits();
    await page.goto('/login');
    await page.getByRole('link', { name: /continue with google/i }).click();
    await consent(page, account.email);
    await page.waitForURL('**/feed');

    // And it can be disconnected again, with the password.
    await page.goto('/settings/security');
    await panel
      .getByRole('listitem')
      .filter({ hasText: 'Google' })
      .getByRole('button', { name: 'Disconnect' })
      .click();
    await panel.getByLabel('Current password', { exact: true }).fill(account.password);
    await panel
      .getByRole('button', { name: /^disconnect$/i })
      .last()
      .click();
    await expect(panel.getByRole('status')).toContainText(/google was disconnected/i);
    await expect(panel.getByTestId('connected-google')).toHaveText('Not connected');
    const token = await tokenFor(account);
    const persisted = await apiAs<{ connected: { provider: string }[] }>(
      token,
      'GET',
      '/api/v1/auth/oauth',
    );
    expect(persisted.connected.map((row) => row.provider.toLowerCase())).not.toContain('google');
    await page.reload();
    await expect(panel.getByTestId('connected-google')).toHaveText('Not connected');
  });
});
