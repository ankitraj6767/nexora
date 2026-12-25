import { test, expect } from '@playwright/test';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';
import {
  uniqueAccount,
  registerThroughUi,
  readVerificationCode,
  createVerifiedAccount,
  signIn,
  clearRateLimits,
} from './helpers/account';

/**
 * Authentication, end to end.
 *
 * The assertions here are about behaviour that could plausibly break, not that pages render. In
 * particular: that the session is genuinely a server-side httpOnly cookie, and that the server's
 * anti-enumeration response survives the trip through the UI.
 */

test.describe('authentication', () => {
  test('a signed-out visitor cannot reach the feed', async ({ page }) => {
    await page.goto('/feed');

    // The gate is server-side, so this is a redirect rather than a client-side bounce. A client
    // bounce would mean the page shell had already been sent to an unauthenticated browser.
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByLabel('Email or username', { exact: true })).toBeVisible();
  });

  test('registration, verification and first sign-in', async ({ page }) => {
    const account = uniqueAccount('e2ereg');

    await registerThroughUi(page, account);

    // Registration always returns 202, whether or not the address was taken, so the app moves to
    // the verification step rather than claiming an account was created.
    await expect(page).toHaveURL(/\/verify/);
    await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible();

    const code = await readVerificationCode(account.email);
    await page.getByLabel('Six-digit code', { exact: true }).fill(code);
    await page.getByRole('button', { name: /^confirm$/i }).click();

    // Verification establishes a session and starts the optional real guide.
    await page.waitForURL('**/onboarding');
    const token = await tokenFor(account);
    const guide = () =>
      apiAs<{ state: string; completedSteps: number[]; skippedSteps: number[] }>(
        token,
        'GET',
        '/api/v1/users/me/onboarding',
      );
    expect((await guide()).state).toBe('IN_PROGRESS');
    await page.getByRole('button', { name: 'Get started', exact: true }).click();
    await page.waitForURL('**/onboarding/languages');
    await page.getByRole('button', { name: 'Skip for now', exact: true }).click();
    await page.waitForURL('**/onboarding/profile');
    expect(await guide()).toMatchObject({ completedSteps: [1], skippedSteps: [9] });
    // A fresh browser login resumes the first unresolved web screen instead of the feed.
    await page.context().clearCookies({ name: /^nx_[ar]t$/ });
    await page.goto('/login');
    clearRateLimits();
    await page.getByLabel('Email or username', { exact: true }).fill(account.email);
    await page.getByLabel('Password', { exact: true }).fill(account.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL('**/onboarding/profile');
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible();
    await page.goto('/onboarding/done');
    expect((await guide()).state).toBe('IN_PROGRESS');
    await page.getByRole('button', { name: 'Go to your feed', exact: true }).click();
    await page.waitForURL('**/feed');
    expect((await guide()).state).toBe('COMPLETED');
    // A hard navigation can briefly leave an identical textarea in a hidden React Suspense
    // staging buffer. Assert the committed main and that there is still only one visible composer.
    const composer = page
      .locator('main#main')
      .getByPlaceholder("What's happening?", { exact: true });
    await expect(composer).toHaveCount(1);
    await expect(composer).toBeVisible();
    await expect(
      page.getByPlaceholder("What's happening?", { exact: true }).filter({ visible: true }),
    ).toHaveCount(1);
  });

  test('the session cookie is httpOnly and unreadable from JavaScript', async ({
    page,
    context,
  }) => {
    const account = await createVerifiedAccount('e2ecookie');
    await signIn(page, account);

    const cookies = await context.cookies();
    const access = cookies.find((cookie) => cookie.name === 'nx_at');

    expect(access, 'the access cookie should exist after sign-in').toBeTruthy();

    // The whole point of the BFF design in adr/0012. If this ever flips to false, any XSS can
    // exfiltrate a credential that keeps working after the tab closes — the difference between an
    // incident and a breach.
    expect(access?.httpOnly, 'nx_at must be httpOnly').toBe(true);
    expect(access?.sameSite, 'nx_at must be SameSite=Lax').toBe('Lax');

    const refresh = cookies.find((cookie) => cookie.name === 'nx_rt');
    expect(refresh?.httpOnly, 'nx_rt must be httpOnly').toBe(true);

    // And confirm it from inside the page, which is what an attacker actually has.
    const visible = await page.evaluate(() => document.cookie);
    expect(visible).not.toContain('nx_at');
    expect(visible).not.toContain('nx_rt');
  });

  test('a wrong password is reported without revealing whether the account exists', async ({
    page,
  }) => {
    const account = await createVerifiedAccount('e2ewrong');
    clearRateLimits();

    await page.goto('/login');
    await page.getByLabel('Email or username', { exact: true }).fill(account.email);
    await page.getByLabel('Password', { exact: true }).fill('definitely-not-the-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();

    // The server returns one uniform message for wrong-password and unknown-account. The UI must
    // pass it through rather than helpfully distinguishing them, which would undo the control.
    const wrongPasswordMessage = (await alert.textContent()) ?? '';
    expect(wrongPasswordMessage.toLowerCase()).not.toContain('no such');
    expect(wrongPasswordMessage.toLowerCase()).not.toContain("doesn't exist");

    // Same probe with an address that was never registered. Both messages must match.
    clearRateLimits();
    await page.goto('/login');
    await page
      .getByLabel('Email or username', { exact: true })
      .fill(`never-existed-${Date.now()}@nexora.test`);
    await page.getByLabel('Password', { exact: true }).fill('definitely-not-the-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    const unknownAccountMessage = (await page.getByRole('alert').textContent()) ?? '';
    expect(
      unknownAccountMessage,
      'an unknown account and a wrong password must be indistinguishable',
    ).toBe(wrongPasswordMessage);

    // And still signed out.
    await expect(page).toHaveURL(/\/login$/);
  });

  test('signing out clears the session and the feed becomes unreachable', async ({
    page,
    context,
  }) => {
    const account = await createVerifiedAccount('e2eout');
    await signIn(page, account);

    await page.getByRole('button', { name: /sign out/i }).click();
    await page.waitForURL('**/login');

    const cookies = await context.cookies();
    expect(cookies.find((cookie) => cookie.name === 'nx_at')).toBeUndefined();

    await page.goto('/feed');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('an already-signed-in user is redirected away from login and register', async ({ page }) => {
    const account = await createVerifiedAccount('e2eredir');
    await signIn(page, account);

    await page.goto('/login');
    await expect(page).toHaveURL(/\/feed$/);

    await page.goto('/register');
    await expect(page).toHaveURL(/\/feed$/);

    // The landing page too, so a returning visitor is not shown a marketing page.
    await page.goto('/');
    await expect(page).toHaveURL(/\/feed$/);
  });
});
