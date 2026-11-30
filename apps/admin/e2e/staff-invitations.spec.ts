import { test, expect, type Page } from '@playwright/test';
import {
  createAccount,
  enrolTotp,
  grantRole,
  signIn,
  sql,
  totpCode,
  type StaffAccount,
} from './helpers/staff';

/**
 * Staff invitations, end to end, against the real API: an admin invites an address to a role, sees it
 * listed as pending, and revokes it; a moderator is refused the whole surface with the permission named;
 * and the acceptance page takes its token out of the URL and requires a session.
 *
 * <h2>The hardware factor is stood in for, as in `transparency.spec.ts`</h2>
 * `admin:staff:create` is ADMIN's, and ADMIN needs a passkey the console cannot produce. After a genuine
 * password + TOTP sign-in the test appends `webauthn` to the session row — what a completed passkey
 * ceremony writes — and drops the access-token cookie so the middleware refreshes from that row. The
 * permission check, the grant ceiling, step-up and validation are the server's real behaviour.
 *
 * <h2>Not exercised</h2>
 * Accepting a real invitation. The token exists only in the invitation mail, and the invitee would also
 * need a verified email matching it and the role's factor on the accepting session; the API suites cover
 * that path. The acceptance page is exercised with a token the server does not know.
 */

const NO_ACCESS = /You don[’']t have access to this section\./;

async function staff(prefix: string, ...roles: string[]): Promise<StaffAccount> {
  const { account, accessToken } = await createAccount(prefix);
  await enrolTotp(account, accessToken);
  for (const role of roles) {
    grantRole(account, role);
  }
  return account;
}

/** See the file comment: what a passkey ceremony writes, then a token refresh to carry it. */
async function satisfyHardwareFactor(page: Page, account: StaffAccount): Promise<void> {
  sql(
    `UPDATE auth_session SET auth_methods = array_append(auth_methods, 'webauthn')
     WHERE user_id = '${account.userId}' AND revoked_at IS NULL
       AND NOT ('webauthn' = ANY(auth_methods))`,
  );
  await page.context().clearCookies({ name: 'nxs_at' });
}

/**
 * A TOTP code from the next 30-second step. The sign-in spent a code in the current step, and the server
 * refuses a replay within one, so waiting for the boundary is what makes this code usable.
 */
async function nextStepCode(secret: string): Promise<string> {
  const period = 30_000;
  const wait = period - (Date.now() % period) + 500;
  await new Promise((resolve) => setTimeout(resolve, wait));
  return totpCode(secret);
}

/** Opens a `ConfirmButton`'s dialogue and presses its confirm action. */
async function confirm(page: Page, trigger: string, action: string) {
  await page.getByRole('button', { name: trigger }).first().click();
  const dialog = page.getByRole('dialog').filter({ visible: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: action, exact: true }).click();
}

test.describe('staff invitations', () => {
  test('an admin invites an address, sees it pending, and revokes it', async ({ page }) => {
    // Enrolment and sign-in may each wait out a TOTP step, and step-up may need a third.
    test.setTimeout(150_000);

    const admin = await staff('csinv');
    await signIn(page, admin);
    grantRole(admin, 'ADMIN');
    await satisfyHardwareFactor(page, admin);

    await page.goto('/staff');
    await expect(page.getByRole('heading', { name: 'Staff & roles', level: 1 })).toBeVisible();
    const invitePanel = page.locator('section', {
      has: page.getByRole('heading', { name: 'Invite a staff member' }),
    });
    await expect(invitePanel.getByText(NO_ACCESS)).toHaveCount(0);

    const marker = `pw-${Date.now().toString(36)}`;
    const reason = `Joining the support rota for launch week, ${marker}.`;
    await invitePanel.getByLabel('Email address', { exact: true }).fill(`${marker}@nexora.test`);
    // Only roles below ADMIN are offered, and never super admin.
    const role = invitePanel.getByLabel('Role', { exact: true });
    await expect(role.locator('option', { hasText: /^Super admin/ })).toHaveCount(0);
    await expect(role.locator('option', { hasText: /^Admin —/ })).toHaveCount(0);
    await role.selectOption('SUPPORT');
    await invitePanel.getByLabel(/^Why/).fill(reason);

    await confirm(page, 'Send invitation', 'Send');

    // Step-up is asked for only if the server answers STEP_UP_REQUIRED; handle either.
    const sent = invitePanel.getByRole('status').filter({ hasText: /Invitation for Support sent/ });
    const stepUp = invitePanel.getByLabel('Authenticator or recovery code', { exact: true });
    await expect(sent.or(stepUp)).toBeVisible({ timeout: 20_000 });
    if (await stepUp.isVisible()) {
      await stepUp.fill(await nextStepCode(admin.totpSecret ?? ''));
      await invitePanel.getByRole('button', { name: 'Confirm and apply' }).click();
    }
    await expect(sent).toBeVisible({ timeout: 20_000 });
    // The masked hint, never the address.
    await expect(page.getByText(`${marker}@nexora.test`)).toHaveCount(0);

    // Listed as pending, found by its unique justification (the hint is not unique across runs).
    await page.goto('/staff?status=PENDING');
    const row = page.locator('li', { hasText: marker });
    await expect(row).toHaveCount(1);
    await expect(row.getByText('PENDING', { exact: true })).toBeVisible();
    await expect(row.getByText('p•••@nexora.test', { exact: true })).toBeVisible();

    // Revoke: behind a written reason and a confirmation, no step-up.
    await row.getByText('Revoke…').click();
    await row.getByLabel(/^Why/).fill(`Sent to the wrong person, withdrawing ${marker}.`);
    await row.getByRole('button', { name: 'Revoke invitation' }).click();
    const dialog = page.getByRole('dialog').filter({ visible: true });
    await dialog.getByRole('button', { name: 'Revoke', exact: true }).click();
    await expect(dialog).toBeHidden();

    // Gone from the pending list, present as revoked.
    await expect(page.locator('li', { hasText: marker })).toHaveCount(0);
    await page.goto('/staff?status=REVOKED');
    await expect(
      page.locator('li', { hasText: marker }).getByText('REVOKED', { exact: true }),
    ).toBeVisible();
  });

  test('a moderator is refused invitations with the permission named', async ({ page }) => {
    const moderator = await staff('csinm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/staff');

    const invitations = page.locator('section', {
      has: page.getByRole('heading', { name: 'Invitations', exact: true }),
    });
    await expect(invitations.getByText(NO_ACCESS)).toBeVisible();
    await expect(invitations.getByText('admin:staff:read')).toBeVisible();
    // Inviting cannot work for this role, so the form is not offered.
    await expect(page.getByRole('button', { name: 'Send invitation' })).toHaveCount(0);
  });

  test('the acceptance page needs a session and never keeps the token in the URL', async ({
    page,
  }) => {
    const token = `not-a-real-token-${Date.now().toString(36)}`;

    // Signed out: to sign-in, with the return path and without the token.
    await page.goto(`/staff/accept?token=${token}`);
    await expect(page).toHaveURL(/\/login\?next=%2Fstaff%2Faccept$/);

    // A signed-in account that is not staff reaches the page, outside the console shell.
    const invitee = await staff('csacc');
    await signIn(page, invitee);
    await page.goto(`/staff/accept?token=${token}`);
    await expect(page).toHaveURL(/\/staff\/accept$/);
    await expect(page.getByRole('heading', { name: 'Accept a staff invitation' })).toBeVisible();
    await expect(page.getByText(/need a passkey/)).toBeVisible();
    expect(await page.content()).not.toContain(token);

    // The server does not know the token: one answer for every link that is not open for this account.
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: "can't be accepted by this account" }),
    ).toBeVisible();
    expect(await page.content()).not.toContain(token);
  });
});
