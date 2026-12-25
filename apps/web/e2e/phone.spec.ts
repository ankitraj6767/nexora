import { test, expect, type Page } from '@playwright/test';
import {
  API_URL,
  clearRateLimits,
  createVerifiedAccount,
  readSmsCode,
  signIn,
  uniquePhone,
} from './helpers/account';

/**
 * A phone number on the account, and signing in with a texted code, through the web app.
 *
 * Skipped when the API reports it cannot text (`NEXORA_SMS_PROVIDER=disabled`), because then the screens
 * correctly do not offer either flow.
 */

function panel(page: Page, heading: RegExp) {
  return page.locator('section').filter({ has: page.getByRole('heading', { name: heading }) });
}

test.describe('phone', () => {
  test.beforeAll(async () => {
    const config = (await (await fetch(`${API_URL}/api/v1/meta/config`)).json()) as {
      capabilities?: { phoneSignIn?: boolean };
    };
    test.skip(!config.capabilities?.phoneSignIn, 'the API cannot send texts');
  });

  test('add a number with the password, then sign in with a text', async ({ page, browser }) => {
    test.setTimeout(120_000);
    const account = await createVerifiedAccount('e2ephone');
    const phone = uniquePhone();
    await signIn(page, account);

    await page.goto('/settings/security');
    const phonePanel = panel(page, /^phone number$/i);
    await phonePanel.getByRole('button', { name: /add a phone number/i }).click();
    await phonePanel
      .getByLabel('Phone number', { exact: true })
      .fill(`${phone.slice(0, 3)} ${phone.slice(3)}`);
    await phonePanel.getByLabel('Current password', { exact: true }).fill(account.password);
    await phonePanel.getByRole('button', { name: /send code/i }).click();
    await expect(phonePanel.getByRole('status')).toContainText(/texted it a code/i);
    await expect(phonePanel.getByLabel('Phone number', { exact: true })).toBeDisabled();
    await expect(phonePanel.getByLabel('Current password', { exact: true })).toBeDisabled();

    const addCode = await readSmsCode(phone, 'auth.phone-verification');
    await phonePanel.getByLabel('Code sent to the number', { exact: true }).fill(addCode);
    await phonePanel.getByRole('button', { name: /confirm number/i }).click();
    await expect(phonePanel.getByRole('status')).toContainText(/number saved/i);
    await expect(phonePanel.getByTestId('phone-number')).toHaveText(
      `${phone.slice(0, 3)}••••••${phone.slice(-4)}`,
    );

    // A fresh browser signs in with the number alone.
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    clearRateLimits();
    await otherPage.goto('/login');
    await otherPage.getByRole('link', { name: /sign in with a text message/i }).click();
    await otherPage.getByLabel('Phone number', { exact: true }).fill(phone);
    await otherPage.getByRole('button', { name: /text me a code/i }).click();
    await expect(otherPage.getByRole('status')).toContainText(/texted it a sign-in code/i);
    const signInCode = await readSmsCode(phone, 'auth.phone-sign-in');
    await otherPage.getByLabel('Six-digit code', { exact: true }).fill(signInCode);
    await otherPage.getByRole('button', { name: /^sign in$/i }).click();
    await otherPage.waitForURL('**/feed');
    await expect(otherPage.getByRole('button', { name: /sign out/i })).toBeVisible();
    await other.close();

    // Remove it again; the password is asked for because this account has no second factor.
    await page.goto('/settings/security');
    await phonePanel.getByRole('button', { name: /^remove$/i }).click();
    await phonePanel.getByLabel('Current password', { exact: true }).fill(account.password);
    await phonePanel.getByRole('button', { name: /remove number/i }).click();
    await expect(phonePanel.getByRole('status')).toContainText(/number removed/i);
    await expect(phonePanel.getByTestId('phone-number')).toHaveCount(0);
  });

  test('a wrong code is an error, not a sign-in', async ({ page }) => {
    clearRateLimits();
    await page.goto('/login/phone');
    await page.getByLabel('Phone number', { exact: true }).fill(uniquePhone());
    await page.getByRole('button', { name: /text me a code/i }).click();
    // Same answer for a number that is on no account.
    await expect(page.getByRole('status')).toContainText(/if that number is on a/i);
    await page.getByLabel('Six-digit code', { exact: true }).fill('000000');
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await expect(page.locator('form').getByRole('alert')).toContainText(/code isn't correct/i);
    await expect(page).toHaveURL(/\/login\/phone/);
  });
});
