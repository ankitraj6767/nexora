import { test, expect, type Page } from '@playwright/test';
import {
  clearRateLimits,
  createVerifiedAccount,
  readVerificationCode,
  signIn,
  uniqueAccount,
} from './helpers/account';
import { totp, type TotpParameters } from './helpers/totp';

/**
 * Security settings, end to end: password, authenticator app with step-up, email change, devices.
 *
 * Until this screen existed every one of these worked on the API and had no surface in the browser, and
 * the security-alert emails linked to `/settings/security` and `/settings/security/sessions` — both 404s.
 */

function panel(page: Page, heading: RegExp) {
  return page
    .locator('main#main')
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: heading }) });
}

test.describe('security settings', () => {
  test('the settings hub links to security and the email links resolve', async ({ page }) => {
    const account = await createVerifiedAccount('e2esechub');
    await signIn(page, account);

    await page.goto('/settings');
    await page.getByRole('link', { name: /^security/i }).click();
    await expect(page.getByRole('heading', { name: 'Security', level: 1 })).toBeVisible();

    await page.goto('/settings/security/sessions');
    await expect(page.getByRole('heading', { name: /where you’re signed in/i })).toBeVisible();
    await expect(
      page.getByRole('main').getByText('This device', { exact: true }).filter({ visible: true }),
    ).toBeVisible();
  });

  test('changing the password signs out other devices and the new one works', async ({
    page,
    browser,
  }) => {
    const account = await createVerifiedAccount('e2esecpw');

    // A second browser, standing in for another device. (The fixture's own verification session is a
    // third, which is why the counts below are matched as numbers rather than as "1".)
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await signIn(otherPage, account);

    await signIn(page, account);
    await page.goto('/settings/security');
    const password = panel(page, /^password$/i);
    await password.getByRole('button', { name: /change password/i }).click();
    const next = `${account.password}-changed`;
    await password.getByLabel('Current password', { exact: true }).fill(account.password);
    await password.getByLabel('New password', { exact: true }).fill(next);
    await password.getByLabel('Confirm new password', { exact: true }).fill(next);
    await password.getByRole('button', { name: /save new password/i }).click();
    await expect(password.getByRole('status')).toContainText(
      /\d+ other devices? (was|were) signed out/i,
    );

    // The other device's session is gone: its next navigation lands on sign-in.
    await otherPage.goto('/settings');
    await expect(otherPage).toHaveURL(/\/login/);
    await other.close();

    // And this browser is still signed in.
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  });

  test('authenticator app: enrol, recovery codes, step-up, email change, turn off', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const account = await createVerifiedAccount('e2esectotp');
    await signIn(page, account);
    await page.goto('/settings/security');

    // ---- enrol
    const totpPanel = panel(page, /^authenticator app$/i);
    await totpPanel.getByRole('button', { name: /set up authenticator app/i }).click();
    const key = (await totpPanel.getByLabel('Setup key').textContent())?.replace(/\s/g, '') ?? '';
    expect(key.length).toBeGreaterThanOrEqual(16);
    const parameters: TotpParameters = { secret: key, digits: 6, period: 30, algorithm: 'sha1' };

    const enrolledAt = Date.now();
    await totpPanel.getByLabel('Code from your app', { exact: true }).fill(totp(parameters));
    await totpPanel.getByRole('button', { name: /turn on/i }).click();

    // ---- recovery codes, once
    const codes = totpPanel.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem');
    await expect(codes.first()).toBeVisible();
    expect(await codes.count()).toBeGreaterThanOrEqual(8);
    await Promise.all([
      page.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame() }),
      totpPanel.getByRole('button', { name: /i’ve saved them/i }).click(),
    ]);
    await expect(totpPanel.getByText(/unused recovery codes left/i)).toBeVisible();
    await expect(totpPanel.getByRole('list', { name: 'Recovery codes' })).toHaveCount(0);

    // ---- email change. Confirming the authenticator put `otp` into this session, which opens the
    // 15-minute step-up window, so no prompt appears here — the prompt's code path is exercised by the
    // password-only test below, and a fresh-window prompt would need a 15-minute wait.
    const newEmail = uniqueAccount('e2enewmail').email;
    const email = panel(page, /^email address$/i);
    await email.getByRole('button', { name: /change email/i }).click();
    await email.getByLabel('New email address', { exact: true }).fill(newEmail);
    await email.getByRole('button', { name: /send code/i }).click();
    await expect(email.getByLabel('Code sent to the new address', { exact: true })).toBeVisible();
    await expect(email.getByLabel('New email address', { exact: true })).toBeDisabled();
    await expect(email.getByLabel('New email address', { exact: true })).toHaveValue(newEmail);
    const steppedUpAt = enrolledAt;

    const emailCode = await readVerificationCode(newEmail);
    await email.getByLabel('Code sent to the new address', { exact: true }).fill(emailCode);
    await email.getByRole('button', { name: /confirm change/i }).click();
    await expect(email.getByRole('status')).toContainText(/email changed/i);

    // ---- turn off: inside the 15-minute step-up window, so no prompt this time
    await totpPanel.getByRole('button', { name: /turn off/i }).click();
    await expect(
      totpPanel.getByRole('button', { name: /set up authenticator app/i }),
    ).toBeVisible();
    expect(Date.now() - steppedUpAt).toBeLessThan(15 * 60 * 1000);

    // The new address now signs in, with only a password again.
    clearRateLimits();
    await page.getByRole('button', { name: /sign out/i }).click();
    await page.waitForURL('**/login');
    await signIn(page, { ...account, email: newEmail });
  });

  test('a password-only account is told why a step-up cannot be done', async ({ page }) => {
    const account = await createVerifiedAccount('e2esecnf');
    await signIn(page, account);
    await page.goto('/settings/security');

    const email = panel(page, /^email address$/i);
    await email.getByRole('button', { name: /change email/i }).click();
    await email
      .getByLabel('New email address', { exact: true })
      .fill(uniqueAccount('e2enofactor').email);
    await email.getByRole('button', { name: /send code/i }).click();
    await expect(email.getByText(/your account does not have one yet/i)).toBeVisible();
  });

  test('signing out everywhere else ends the other session', async ({ page, browser }) => {
    const account = await createVerifiedAccount('e2esecrevoke');
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await signIn(otherPage, account);
    await signIn(page, account);

    await page.goto('/settings/security/sessions');
    const devices = panel(page, /^devices$/i);
    await devices.getByRole('button', { name: /sign out everywhere else/i }).click();
    await expect(devices.getByRole('status')).toHaveText(/^signed out [1-9]\d* other devices?\.$/i);

    await otherPage.goto('/settings');
    await expect(otherPage).toHaveURL(/\/login/);
    await page.reload();
    await expect(devices.getByText('This device', { exact: true })).toBeVisible();
    await other.close();
  });
});
