import { test, expect, type Page } from '@playwright/test';
import {
  createAccount,
  enrolTotp,
  grantRole,
  signIn,
  sql,
  type StaffAccount,
} from './helpers/staff';

/**
 * Transparency reports, end to end, against the real API: generate a draft for last month, read every
 * section of it, see the publish confirmation, and the named refusal for a role without the permission.
 *
 * <h2>The hardware factor is stood in for, and only that</h2>
 * `admin:transparency-report:write` belongs to `TRUST_SAFETY_ADMIN`, `ADMIN` and `SUPER_ADMIN`, all of which
 * need a WebAuthn factor on the session — and the console has no WebAuthn client (see `step-up-actions.ts`),
 * so no role that holds this permission can be reached through the console's own sign-in. Asserting only a
 * refusal would leave the generate and detail screens untested against the real API.
 *
 * So after a genuine password + TOTP sign-in, the test does to the session row exactly what a completed
 * passkey ceremony does (`WebauthnService.recordStrongFactor` appends `webauthn` to `auth_session
 * .auth_methods`) and drops the access-token cookie, so the console's middleware refreshes and the API
 * reissues a token from that row. Everything after that — the permission check, the staff-factor check,
 * validation, the stored snapshot — is the server's real behaviour.
 *
 * <h2>Not exercised</h2>
 * Publishing. It is irreversible and would put a test report on the public listing of a shared development
 * API, so the test opens the confirmation, checks it states the consequence, and cancels.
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

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

test.describe('transparency reports', () => {
  test('a trust & safety admin generates last month’s report and reads every section', async ({
    page,
  }) => {
    const admin = await staff('cstr');
    await signIn(page, admin);
    grantRole(admin, 'TRUST_SAFETY_ADMIN');
    await satisfyHardwareFactor(page, admin);

    await page.goto('/');
    await page.getByRole('link', { name: 'Transparency reports' }).first().click();
    await expect(
      page.getByRole('heading', { name: 'Transparency reports', level: 1 }),
    ).toBeVisible();
    await expect(page.getByText(NO_ACCESS)).toHaveCount(0);

    const firstDay = page.getByLabel('First day', { exact: true });
    const lastDay = page.getByLabel('Last day', { exact: true });
    const generate = page.getByRole('button', { name: 'Generate draft' });

    // The server refuses a period that has not finished, and its message lands under the last-day input.
    const today = new Date();
    await firstDay.fill(utcDay(new Date(today.getTime() - 7 * 86_400_000)));
    await lastDay.fill(utcDay(today));
    await generate.click();
    await expect(
      page.getByText('A report can only cover days that have finished (UTC).').first(),
    ).toBeVisible();
    await expect(lastDay).toHaveAttribute('aria-invalid', 'true');

    // And one longer than 366 days.
    await firstDay.fill(utcDay(new Date(today.getTime() - 400 * 86_400_000)));
    await lastDay.fill(utcDay(new Date(today.getTime() - 2 * 86_400_000)));
    await generate.click();
    await expect(page.getByText('A report covers at most a year.').first()).toBeVisible();

    // Last calendar month, UTC: always complete.
    const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
    await firstDay.fill(utcDay(start));
    await lastDay.fill(utcDay(end));
    await generate.click();

    // Generation navigates to the draft's own page, which renders every section of the body.
    await expect(
      page.getByRole('heading', { name: /^Transparency report: /, level: 1 }),
    ).toBeVisible();
    await expect(page.getByText('Draft', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(`${utcDay(start)} → ${utcDay(end)}`)).toBeVisible();
    for (const section of [
      'Reports received',
      'Cases opened',
      'Decisions',
      'Appeals',
      'Time to decision',
      'Geographic restrictions',
    ]) {
      await expect(page.getByRole('heading', { name: section, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('table', { name: 'Reports received by reason' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Decisions by action' })).toBeVisible();

    // The publish confirmation states that it is public and permanent. Cancelled: see the file comment.
    await page.getByRole('button', { name: 'Publish report' }).click();
    const dialog = page.getByRole('dialog').filter({ visible: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('public');
    await expect(dialog).toContainText('cannot be undone');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    // The draft is listed, still a draft.
    await page.getByRole('link', { name: 'All reports' }).click();
    await expect(page.getByRole('table', { name: 'Transparency reports' })).toBeVisible();
    await expect(page.getByText('Not published').first()).toBeVisible();
  });

  test('a moderator is refused transparency reports with the permission named', async ({
    page,
  }) => {
    const moderator = await staff('cstrm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/transparency-reports');
    await expect(page.getByText(NO_ACCESS)).toBeVisible();
    await expect(page.getByText('admin:transparency-report:write').first()).toBeVisible();
    // The same permission gates generation, so the form is not offered.
    await expect(page.getByRole('button', { name: 'Generate draft' })).toHaveCount(0);
  });
});
