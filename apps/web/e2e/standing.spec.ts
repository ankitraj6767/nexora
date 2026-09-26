import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';

/**
 * Account standing and appeals.
 *
 * Covers the screen for an account in good standing — which must exist and say so, rather than appearing only
 * when something has gone wrong. The decision → notice → appeal path itself is exercised against the real API
 * by `scripts/smoke-moderation.sh`, which owns the staff fixtures a decision needs; this file does not duplicate
 * the shared-queue claiming that suite documents as order-sensitive.
 */
test.describe('account standing', () => {
  test('a new account sees that it is in good standing, from settings', async ({ page }) => {
    const account = await createVerifiedAccount('e2estand');
    await signIn(page, account);

    await page.goto('/settings');
    await page
      .locator('main')
      .getByRole('link', { name: /^account standing/i })
      .click();
    await expect(page.getByRole('heading', { name: 'Account standing', level: 1 })).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Your account is in good standing' }),
    ).toBeVisible();
    await expect(page.getByText('No active strikes.')).toBeVisible();
    await expect(page.getByText(/haven’t filed any appeals/i)).toBeVisible();
  });
});
