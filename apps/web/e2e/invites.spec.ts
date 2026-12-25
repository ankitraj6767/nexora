import { test, expect, type Page } from '@playwright/test';
import {
  clearRateLimits,
  createVerifiedAccount,
  readVerificationCode,
  registerThroughUi,
  signIn,
  uniqueAccount,
} from './helpers/account';

/**
 * Invite links, end to end: mint one in settings, open it signed out, register through it, and see the
 * inviter told and followed.
 *
 * The properties worth a browser test are the seams: that the token reaches the registration request through
 * the landing's httpOnly cookie (not the page, not a query string), that redemption only completes on
 * verification, and that a revoked link lands on the same "not valid" page as one that never existed.
 */

/** The `/join/{token}` path of a minted link, whatever origin `NEXT_PUBLIC_SITE_URL` gave it. */
function joinPathOf(url: string): { path: string; token: string } {
  const { pathname } = new URL(url);
  const match = /^\/join\/([^/]+)$/.exec(pathname);
  if (!match?.[1]) {
    throw new Error(`Not an invite URL: ${url}`);
  }
  return { path: pathname, token: decodeURIComponent(match[1]) };
}

async function mintInvite(page: Page, maxUses: number): Promise<{ path: string; token: string }> {
  await page.goto('/settings/invites');
  await expect(page.getByRole('heading', { name: 'Invite links', level: 1 })).toBeVisible();
  const form = page.getByRole('main').getByRole('region', { name: 'Create a link', exact: true });
  await form.getByRole('spinbutton', { name: 'Maximum uses', exact: true }).fill(String(maxUses));
  await form
    .getByRole('combobox', { name: 'Expires', exact: true })
    .selectOption({ label: 'In 7 days' });
  clearRateLimits();
  await form.getByRole('button', { name: 'Create link', exact: true }).click();

  const field = form.getByRole('textbox', { name: 'Invite link', exact: true });
  await expect(field).toBeVisible();
  const url = await field.inputValue();
  return joinPathOf(url);
}

test.describe('invite links', () => {
  test('create → landing → register with the token → inviter is notified and followed', async ({
    page,
    browser,
  }) => {
    const inviter = await createVerifiedAccount('e2einviter');
    await signIn(page, inviter);

    const { path, token } = await mintInvite(page, 5);
    await expect(page.getByText(/shown only this once/i)).toBeVisible();
    // Scope the one owned row in the main landmark; a hidden streamed copy can transiently
    // carry identical counts outside it. The list never has the token, only its metadata.
    const links = page
      .getByRole('main')
      .getByRole('region')
      .filter({ has: page.getByRole('heading', { name: 'Your links', exact: true, level: 2 }) });
    const ownedInvite = links.getByRole('listitem');
    await expect(links).toHaveCount(1);
    await expect(ownedInvite).toHaveCount(1);
    await expect(ownedInvite.getByText('0 of 5 uses', { exact: true })).toBeVisible();
    await expect(ownedInvite.getByText('Active', { exact: true })).toBeVisible();
    const createdAt = await ownedInvite.locator('time').getAttribute('datetime');
    if (!createdAt) throw new Error('The invite row did not identify its creation time.');

    // A separate, signed-out browser: the person the link was sent to.
    const guest = await browser.newContext();
    const invitee = { ...uniqueAccount('e2einvitee'), displayName: 'Invited Probe' };
    try {
      const landing = await guest.newPage();
      clearRateLimits();
      await landing.goto(path);
      await expect(
        landing.getByRole('heading', { name: new RegExp(`${inviter.displayName} invited you`) }),
      ).toBeVisible();
      // In the address bar, and nowhere in what the page says.
      expect(await landing.locator('body').innerText()).not.toContain(token);

      await landing.getByRole('button', { name: 'Create your account' }).click();
      await landing.waitForURL('**/register');
      await expect(landing.getByText(/joining through an invite/i)).toBeVisible();

      const cookie = (await guest.cookies()).find((candidate) => candidate.name === 'nx_invite');
      expect(cookie, 'the landing should leave the token in its cookie').toBeTruthy();
      expect(cookie?.httpOnly, 'nx_invite must be httpOnly').toBe(true);
      expect(cookie?.path).toBe('/register');
      expect(await landing.evaluate(() => document.cookie)).not.toContain('nx_invite');

      await registerThroughUi(landing, invitee);
      await expect(landing).toHaveURL(/\/verify/);
      // Spent on submission: the server holds the redemption as pending from here.
      expect((await guest.cookies()).some((candidate) => candidate.name === 'nx_invite')).toBe(
        false,
      );

      const code = await readVerificationCode(invitee.email);
      await landing.getByLabel('Six-digit code', { exact: true }).fill(code);
      await landing.getByRole('button', { name: /^confirm$/i }).click();
      await landing.waitForURL('**/onboarding');
      await landing.getByRole('button', { name: 'Skip for now', exact: true }).click();
      await landing.waitForURL('**/feed');
    } finally {
      await guest.close();
    }

    // Verification completed the redemption: the inviter is told, asynchronously.
    const inbox = page.getByRole('main');
    await expect(async () => {
      await page.goto('/notifications');
      const invitation = inbox.getByText('Invited Probe joined through your invite', {
        exact: true,
      });
      await expect(invitation).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    const row = inbox.getByRole('listitem').filter({ hasText: 'joined through your invite' });
    await expect(row.getByRole('link', { name: 'View profile' })).toHaveAttribute(
      'href',
      `/u/${invitee.handle}`,
    );

    // …and followed (the inviter's account is open by default, so this is a follow, not a request).
    await expect(async () => {
      await page.goto(`/u/${inviter.handle}/followers`);
      const follower = page
        .getByRole('main')
        .getByRole('link', { name: invitee.displayName, exact: true });
      await expect(follower).toBeVisible({ timeout: 2_000 });
      await expect(follower).toHaveAttribute('href', `/u/${invitee.handle}`, { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });

    // One verified use counted against the limit of the same row.
    await page.goto('/settings/invites');
    await expect(links).toHaveCount(1);
    await expect(ownedInvite).toHaveCount(1);
    await expect(ownedInvite.locator('time')).toHaveAttribute('datetime', createdAt);
    await expect(ownedInvite.getByText('1 of 5 uses', { exact: true })).toBeVisible();
  });

  test('a revoked link lands on the same "not valid" page as an unknown one', async ({
    page,
    browser,
  }) => {
    const inviter = await createVerifiedAccount('e2erevoke');
    await signIn(page, inviter);
    const { path } = await mintInvite(page, 1);
    await page.getByRole('button', { name: 'Done' }).click();

    await page.getByRole('button', { name: 'Revoke' }).first().click();
    await expect(page.getByText(/Revoke this link\?/)).toBeVisible();
    await page.getByRole('button', { name: 'Revoke' }).first().click();
    await expect(page.getByText('Revoked', { exact: true }).first()).toBeVisible();

    const guest = await browser.newContext();
    try {
      const landing = await guest.newPage();
      for (const target of [path, '/join/thisIsNotARealInviteToken0']) {
        clearRateLimits();
        await landing.goto(target);
        await expect(
          landing.getByRole('heading', { name: 'This invite isn’t valid anymore' }),
        ).toBeVisible();
        await expect(landing.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
          'href',
          '/register',
        );
      }
      // No pending invite to carry.
      expect((await guest.cookies()).some((candidate) => candidate.name === 'nx_invite')).toBe(
        false,
      );
    } finally {
      await guest.close();
    }
  });
});
