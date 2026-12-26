import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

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

    const preferences = page.locator('main#main');
    const reactions = preferences.getByLabel('Reactions to your posts — In app', { exact: true });
    await expect(reactions).toBeChecked();
    await expect(reactions).toBeEnabled();
    // Controlled settings do not optimistically flip before the exact native receipt.
    await reactions.click();
    await expect(preferences.getByText(/reactions to your posts: saved/i)).toBeVisible();
    await expect(reactions).not.toBeChecked();

    // Verify the actual native persisted preference and provider capability; do not infer
    // availability from copy or advance only on an optimistic visual check.
    const token = await tokenFor(account);
    const current = await apiAs<{
      pushAvailable: boolean;
      emailAvailable: boolean;
      categories: { category: string; inApp: boolean }[];
    }>(token, 'GET', '/api/v1/users/me/notification-preferences');
    expect(current.categories.find((row) => row.category === 'REACTION')?.inApp).toBe(false);
    expect(current.categories.find((row) => row.category === 'MESSAGE')?.inApp).toBe(true);
    const push = preferences.getByLabel('Reactions to your posts — Push', { exact: true });
    if (!current.pushAvailable) {
      await expect(push).toBeDisabled();
      await expect(
        preferences.getByText(
          current.emailAvailable
            ? /push notifications are not available yet/i
            : /push and email delivery are unavailable now/i,
        ),
      ).toBeVisible();
    } else await expect(push).toBeEnabled();

    await page.reload();
    await expect(reactions).toBeVisible();
    await expect(reactions).not.toBeChecked();
    await expect(preferences.getByLabel('New messages — In app', { exact: true })).toBeChecked();
  });

  test('language and time zone can be changed; the privacy region cannot', async ({ page }) => {
    const account = await createVerifiedAccount('e2elang');
    await signIn(page, account);

    await page.goto('/settings/language');
    const main = page.locator('main#main');
    const locale = main.getByLabel('Language', { exact: true });
    const timezone = main.getByLabel('Time zone', { exact: true });
    await expect(locale).toHaveCount(1);
    await expect(timezone).toHaveCount(1);
    await expect(
      page.getByLabel('Language', { exact: true }).filter({ visible: true }),
    ).toHaveCount(1);
    await expect(
      page.getByLabel('Time zone', { exact: true }).filter({ visible: true }),
    ).toHaveCount(1);
    await expect(locale).toBeEnabled();
    await expect(timezone).toBeEnabled();
    await locale.selectOption('hi-IN');
    await timezone.selectOption('Europe/Berlin');
    await expect(locale).toHaveValue('hi-IN');
    await expect(timezone).toHaveValue('Europe/Berlin');
    const save = main.getByRole('button', { name: /^save$/i });
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    await expect(main.getByLabel('भाषा', { exact: true })).toHaveValue('hi-IN');
    await expect(main.getByLabel('समय क्षेत्र', { exact: true })).toHaveValue('Europe/Berlin');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    await expect(main.getByLabel('भाषा', { exact: true })).toHaveValue('hi-IN');
    await expect(main.getByLabel('समय क्षेत्र', { exact: true })).toHaveValue('Europe/Berlin');
    // Shown, not editable.
    const region = page.getByRole('region', { name: 'देश और निजता क्षेत्र', exact: true });
    await expect(region.getByRole('heading', { name: 'देश और निजता क्षेत्र' })).toBeVisible();
    await expect(
      region.locator('input, select, textarea, button, [contenteditable=true]'),
    ).toHaveCount(0);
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
    const main = page.locator('main#main');
    const dark = main.getByRole('radio', { name: /^Dark/ });
    await expect(dark).toBeEnabled();
    await dark.click();
    await expect(main.getByText('Saved.', { exact: true })).toBeVisible();
    await expect(dark).toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect((await page.context().cookies()).find((c) => c.name === 'nx_theme')?.value).toBe('dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(dark).toBeChecked();

    const system = main.getByRole('radio', { name: /^System/ });
    await expect(system).toBeEnabled();
    await system.click();
    await expect(main.getByText('Saved.', { exact: true })).toBeVisible();
    await expect(system).toBeChecked();
    expect((await page.context().cookies()).some((c) => c.name === 'nx_theme')).toBe(false);
    await page.reload();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /./);
    await expect(system).toBeChecked();
  });

  test('data saver applies only after the confirmed cookie and a document reload', async ({
    page,
  }) => {
    const account = await createVerifiedAccount('e2edatasaver');
    await signIn(page, account);
    await page.goto('/settings/data-saver');
    const main = page.locator('main#main');
    const on = main.getByRole('radio', { name: /^Always on/ });
    await expect(on).toBeEnabled();
    await Promise.all([
      page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame() }),
      on.click(),
    ]);
    await expect(on).toBeEnabled();
    await expect(on).toBeChecked();
    expect((await page.context().cookies()).find((c) => c.name === 'nx_data_saver')?.value).toBe(
      'on',
    );
    const system = main.getByRole('radio', { name: /^Follow my browser/ });
    await Promise.all([
      page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame() }),
      system.click(),
    ]);
    await expect(system).toBeEnabled();
    await expect(system).toBeChecked();
    expect((await page.context().cookies()).some((c) => c.name === 'nx_data_saver')).toBe(false);
  });
});
