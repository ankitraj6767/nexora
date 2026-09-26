import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';

/**
 * Notification, language/region and appearance settings.
 *
 * The notification test is also a regression: the first preference change any account ever made answered
 * 500, because the preference document was copied with an EnumMap constructor that throws on an empty map.
 */

test.describe('preferences', () => {
  test('turning a notification category off persists', async ({ page }) => {
    const account = await createVerifiedAccount('e2enotif');
    await signIn(page, account);

    await page.goto('/settings');
    await page
      .locator('main')
      .getByRole('link', { name: /^notifications/i })
      .click();
    await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();

    const reactions = page.getByLabel('Reactions to your posts — In app', { exact: true });
    await expect(reactions).toBeChecked();
    await reactions.uncheck();
    await expect(page.getByText(/reactions to your posts: saved/i)).toBeVisible();

    // Push and email are disabled while no provider exists, rather than offered and ignored.
    await expect(page.getByLabel('Reactions to your posts — Push', { exact: true })).toBeDisabled();

    await page.reload();
    await expect(
      page.getByLabel('Reactions to your posts — In app', { exact: true }),
    ).not.toBeChecked();
    await expect(page.getByLabel('New messages — In app', { exact: true })).toBeChecked();
  });

  test('language and time zone can be changed; the privacy region cannot', async ({ page }) => {
    const account = await createVerifiedAccount('e2elang');
    await signIn(page, account);

    await page.goto('/settings/language');
    await page.getByLabel('Language', { exact: true }).selectOption('hi-IN');
    await page.getByLabel('Time zone', { exact: true }).selectOption('Europe/Berlin');
    await page.getByRole('button', { name: /^save$/i }).click();
    await expect(page.getByText('Saved.')).toBeVisible();

    await page.reload();
    await expect(page.getByLabel('Language', { exact: true })).toHaveValue('hi-IN');
    await expect(page.getByLabel('Time zone', { exact: true })).toHaveValue('Europe/Berlin');
    // Shown, not editable.
    await expect(page.getByText('Privacy region', { exact: true })).toBeVisible();
    await expect(page.getByRole('combobox', { name: /region/i })).toHaveCount(0);
  });

  test('the API refuses an offset instead of a zone', async () => {
    const account = await createVerifiedAccount('e2ezone');
    const login = await fetch(`${API_URL}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Nexora-Platform': 'web' },
      body: JSON.stringify({ identifier: account.email, password: account.password }),
    });
    const token = ((await login.json()) as { tokens: { accessToken: string } }).tokens.accessToken;
    const response = await fetch(`${API_URL}/api/v1/users/me/preferences`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ timezone: '+05:30' }),
    });
    expect(response.status).toBe(400);
  });

  test('appearance is applied to the page and survives a reload', async ({ page }) => {
    const account = await createVerifiedAccount('e2etheme');
    await signIn(page, account);

    await page.goto('/settings/appearance');
    await page.getByLabel('Dark', { exact: false }).check();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.getByLabel(/^System/).check();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /./);
  });
});
