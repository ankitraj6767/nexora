import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';

/**
 * Languages and direction (brief §56).
 *
 * The locale comes from the account's saved preference, then the `nx_locale` cookie, then `Accept-Language`.
 * `<html lang>` is the catalogue rendered; `<html dir>` follows the language asked for, so an Arabic reader gets a
 * right-to-left layout even while the words are still English.
 */
test.describe('languages', () => {
  // `locale` on the context, not an extra header: Chromium sends its own Accept-Language on navigations and
  // an `extraHTTPHeaders` value is not what the server receives.
  test('Accept-Language picks the Hindi catalogue for a signed-out visitor', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      locale: 'hi-IN',
      extraHTTPHeaders: { 'Accept-Language': 'hi-IN,hi;q=0.9' },
    });
    try {
      const page = await context.newPage();
      await page.goto('/login');
      await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
      await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('साइन इन');
      await expect(page.getByLabel('ईमेल या यूज़रनेम', { exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('a right-to-left language mirrors the layout and falls back to English words', async ({
    browser,
  }) => {
    const context = await browser.newContext({ locale: 'ar' });
    try {
      const page = await context.newPage();
      await page.goto('/login');
      await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      // The skip link is parked off the inline-start edge, so RTL gets no sideways scrollbar from it.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    } finally {
      await context.close();
    }
  });

  test('the device language switcher sets a cookie a signed-out visitor keeps', async ({
    page,
  }) => {
    await page.goto('/login');
    await page.getByLabel('Language', { exact: true }).selectOption('hi');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('साइन इन');
  });

  test("a signed-in account's saved language drives the screens", async ({ page }) => {
    test.slow();
    const account = await createVerifiedAccount('e2ehindi');
    await signIn(page, account);
    await page.goto('/settings/language');
    await page.getByLabel('Language', { exact: true }).selectOption('hi-IN');
    await page.getByRole('button', { name: /^save$/i }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'hi', { timeout: 15_000 });
    await page.goto('/feed');
    await expect(
      page.getByRole('navigation', { name: 'मुख्य' }).getByRole('link', { name: 'होम' }),
    ).toBeVisible();
    await expect(
      page
        .getByRole('main')
        .getByPlaceholder('क्या चल रहा है?', { exact: true })
        .filter({ visible: true }),
    ).toBeVisible();
  });
});
