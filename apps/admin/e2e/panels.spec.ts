import { test, expect, type Page } from '@playwright/test';
import { createAccount, enrolTotp, grantRole, signIn, type StaffAccount } from './helpers/staff';

/**
 * The console's action panels, end to end, against the real API.
 *
 * `console.spec.ts` proves the screens render and refuse per panel. This proves the *controls* do what
 * they say: that a confirmed action reaches the route it names, that a success is reported only when the
 * server said so, and that a refusal is the server's refusal with the needed permission named — which is
 * the whole contract of "no fake buttons".
 *
 * <h2>Which role each test uses, and why that role</h2>
 * `SENIOR_MODERATOR` and `OPERATIONS_ADMIN` are the widest roles reachable with an authenticator code.
 * `TRUST_SAFETY_ADMIN`, `ADMIN` and `SUPER_ADMIN` need a passkey, which this suite cannot produce, so
 * every control gated on their permissions (account state, role grants, contact reads, page
 * verification) is asserted as a *named refusal* rather than a success. That is not a weaker test: it
 * is the test that catches a console reporting success for a request the server refused.
 *
 * <h2>What is deliberately not exercised</h2>
 * The step-up prompt. It only appears after the permission check passes on a step-up route, and every
 * such route here needs a passkey role. Appeal decisions and decision confirmations need a real decided
 * case and a second reviewer; they are asserted as rendering, and the refusal paths are covered by the
 * API suites.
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

/** Opens a `ConfirmButton`'s dialogue and presses its confirm action. */
async function confirm(page: Page, trigger: RegExp | string, action: RegExp | string) {
  await page.getByRole('button', { name: trigger }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: action }).click();
  await expect(dialog).toBeHidden();
}

test.describe('account panels', () => {
  test('a senior moderator ends one session and then every session on an account', async ({
    page,
  }) => {
    // The subject: a fresh account whose email verification left it with a live session.
    const { account: subject } = await createAccount('cssub');
    const reviewer = await staff('csses', 'SENIOR_MODERATOR');
    await signIn(page, reviewer);

    await page.goto(`/users/${subject.userId}`);
    await expect(page.getByRole('heading', { name: `@${subject.handle}` })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Live sessions' })).toBeVisible();

    // Revoke one: the row's End button, a dialogue naming the session, and the server's success.
    await confirm(page, /^End$/, 'End session');
    await expect(page.getByRole('status').filter({ hasText: 'Session ended' })).toBeVisible();

    // Revoke all: disabled until the reason is long enough, then confirmed.
    const endAll = page.getByRole('button', { name: 'End all sessions' });
    await expect(endAll).toBeDisabled();
    // Several reason fields share a label on this screen; each is addressed by its own id.
    await page
      .locator('#session-reason')
      .fill('Suspected takeover reported through support, ticket 4412.');
    await expect(endAll).toBeEnabled();
    await confirm(page, 'End all sessions', 'End all sessions');
    // Zero is a legitimate answer after the single revoke above; both are reported, neither is an error.
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: /session\(s\) ended|no live sessions to end/ })
        .first(),
    ).toBeVisible();
  });

  test('passkey-gated account actions are refused with the permission named', async ({ page }) => {
    const { account: subject } = await createAccount('csref');
    const reviewer = await staff('csrfr', 'SENIOR_MODERATOR');
    await signIn(page, reviewer);
    await page.goto(`/users/${subject.userId}`);

    // Contact reveal: behind a written reason and a confirmation, and refused for this role.
    await expect(page.getByRole('heading', { name: 'Contact details' })).toBeVisible();
    await page.getByLabel(/Why you need it/).fill('Checking the address on file for case 9912.');
    await confirm(page, 'Reveal contact details', 'Read and record');
    await expect(
      page.getByRole('alert').filter({ hasText: 'admin:user:contact:read:case' }),
    ).toBeVisible();

    // Role grant: the matrix supplies the options, SUPER_ADMIN is never among them, and the grant is
    // refused because admin:role:grant is ADMIN-only.
    const roleSelect = page.getByLabel('Role', { exact: true });
    await expect(roleSelect.locator('option', { hasText: /^Super admin/ })).toHaveCount(0);
    await roleSelect.selectOption('SUPPORT');
    await page
      .locator('#grant-justification')
      .fill('Joining the support rota for the launch week.');
    await confirm(page, 'Grant role', 'Grant');
    await expect(page.getByRole('alert').filter({ hasText: 'admin:role:grant' })).toBeVisible();

    // Account state: the transition list excludes the current state, and the change is refused.
    await page.getByLabel(/^Suspend/).check();
    await page.locator('#state-reason').fill('Repeated spam after two warnings, case 7781.');
    await confirm(page, /^Apply Suspended$/, /^Suspend @/);
    await expect(
      page.getByRole('alert').filter({ hasText: 'admin:user:state:write' }),
    ).toBeVisible();
  });
});

test.describe('moderation panels', () => {
  test('escalations render for a senior moderator and refuse the audit-backed history to a moderator', async ({
    page,
  }) => {
    const senior = await staff('csesc', 'SENIOR_MODERATOR');
    await signIn(page, senior);
    await page.getByRole('link', { name: 'Escalations' }).first().click();
    await expect(page.getByRole('heading', { name: 'Escalations & decisions' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Awaiting a second approver' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Escalated cases' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Recent decision activity' })).toBeVisible();
    await expect(
      page.locator('main').getByText(/A recorded decision is not proof of current enforcement/),
    ).toBeVisible();
    const activity = page.locator('main section').filter({
      has: page.getByRole('heading', { name: 'Recent decision activity', exact: true }),
    });
    await expect(activity.getByRole('alert')).toHaveCount(0);
    await expect(page.getByText(NO_ACCESS)).toHaveCount(0);

    await page.getByRole('button', { name: /sign out/i }).click();

    const moderator = await staff('csesm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/escalations');
    // moderation:case:read is MODERATOR's, so the confirmation list renders; the history is audit data.
    await expect(page.getByRole('heading', { name: 'Awaiting a second approver' })).toBeVisible();
    await expect(page.getByText('audit:log:search')).toBeVisible();
  });

  test('the appeals queue renders its review controls or an empty state, and refuses a moderator', async ({
    page,
  }) => {
    const senior = await staff('csapl', 'SENIOR_MODERATOR');
    await signIn(page, senior);
    await page.goto('/appeals');
    await expect(page.getByRole('heading', { name: 'Waiting' })).toBeVisible();
    await expect(
      page.getByText('Review this appeal').first().or(page.getByText('No appeals are waiting.')),
    ).toBeVisible();

    await page.getByRole('button', { name: /sign out/i }).click();
    const moderator = await staff('csapm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/appeals');
    await expect(page.getByText('appeals:appeal:read:any')).toBeVisible();
  });

  test('queue filters say the server applied them to the whole queue', async ({ page }) => {
    const senior = await staff('csqfl', 'SENIOR_MODERATOR');
    await signIn(page, senior);
    await page.goto('/queues?queue=SEV_STANDARD&severity=3');
    await expect(page.getByRole('heading', { name: 'SEV_STANDARD — open cases' })).toBeVisible();
    // Either the filtered queue has cases, and the panel says the server filtered it, or none match.
    await expect(
      page
        .getByText(/Filtered by the server across the whole queue/)
        .or(page.getByText('No open case in this queue matches these filters.')),
    ).toBeVisible();
  });
});

test.describe('operations panels', () => {
  test('an operations admin sees flags, kill switches first, and can change a disabled flag and restore it', async ({
    page,
  }) => {
    const operator = await staff('csops', 'OPERATIONS_ADMIN');
    await signIn(page, operator);
    await page.getByRole('link', { name: 'Feature flags' }).first().click();
    await expect(page.getByRole('heading', { name: 'Feature flags' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Stale flags' })).toBeVisible();

    // Kill switches are ordered first, so the first control is a kill switch control.
    await expect(page.getByText('Kill switch control').first()).toBeVisible();

    /*
     * The round trip on a *disabled* release flag: raise the stored percentage while leaving it off, then
     * put it back. Nobody's experience changes — the master switch is off either way — which is what
     * makes it safe to run against a shared development API.
     */
    const row = page.locator('[id="flag-events.enabled"]');
    test.skip((await row.count()) === 0, 'events.enabled is not defined in this deployment');
    test.skip(
      (await row.locator('.nx-pill-success').count()) > 0,
      'events.enabled is switched on here; not touching a live flag',
    );
    const rollout = row.locator('details').filter({
      has: page.getByText('Edit rollout', { exact: true }),
    });
    await rollout.getByText('Edit rollout', { exact: true }).click();
    const percent = rollout.getByLabel('Rollout %');
    const original = await percent.inputValue();
    const next = original === '7' ? '8' : '7';
    const targeting = row.getByText('Edit targeting rules', { exact: true });
    await targeting.click();
    await expect(row.getByText(/Evaluated top to bottom/)).toBeVisible();
    await targeting.click();

    for (const value of [next, original]) {
      await percent.fill(value);
      await rollout
        .getByLabel(/^Audit note/)
        .fill('Playwright round trip on a disabled flag; restored immediately.');
      await rollout.getByRole('button', { name: 'Apply rollout' }).click();
      const dialog = page.getByRole('dialog', { name: 'Change events.enabled?' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: 'Apply' }).click();
      // The dialogue closes only once the action settled, so the status read below is this change's.
      await expect(dialog).toBeHidden();
      await expect(rollout.getByRole('status')).toContainText('events.enabled is off');
      await expect(percent).toHaveValue(value);
    }
  });

  test('a moderator can read flags and is refused a rollout change with the permission named', async ({
    page,
  }) => {
    const moderator = await staff('csfmd', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/flags');
    await expect(page.getByText(NO_ACCESS)).toHaveCount(0);

    const row = page.locator('[id="flag-events.enabled"]');
    test.skip((await row.count()) === 0, 'events.enabled is not defined in this deployment');
    const rollout = row.locator('details').filter({
      has: page.getByText('Edit rollout', { exact: true }),
    });
    await rollout.getByText('Edit rollout', { exact: true }).click();
    const percent = rollout.getByLabel('Rollout %');
    const original = await percent.inputValue();
    await percent.fill(original === '7' ? '8' : '7');
    await rollout
      .getByLabel(/^Audit note/)
      .fill('Should be refused: moderators cannot write flags.');
    await rollout.getByRole('button', { name: 'Apply rollout' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Apply' }).click();
    await expect(rollout.getByRole('alert')).toContainText('flags:write');
  });

  test('page verification refuses a role without the decide permission, per panel', async ({
    page,
  }) => {
    const operator = await staff('cspvr', 'OPERATIONS_ADMIN');
    await signIn(page, operator);
    await page.getByRole('link', { name: 'Page verification' }).first().click();
    await expect(page.getByRole('heading', { name: 'Page verification' })).toBeVisible();
    await expect(page.getByText(NO_ACCESS)).toBeVisible();
    await expect(page.getByText('pages:verification:decide:any').first()).toBeVisible();
    // The revoke panel still renders its lookup, because the refusal belongs to the server.
    await expect(page.getByLabel('Page slug')).toBeVisible();
  });
});

test.describe('overview and audit', () => {
  test('the overview shows the daily metrics or says why it cannot, and refuses a moderator', async ({
    page,
  }) => {
    const senior = await staff('csmet', 'SENIOR_MODERATOR');
    await signIn(page, senior);
    await expect(page.getByRole('heading', { name: 'Audience' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Retention', exact: true })).toBeVisible();
    // A figure under the minimum bucket size is refused by the server and must never render as a chart
    // of zeroes. Either there is a chart (with its table) or the refusal is explained.
    await expect(
      page
        .getByText(/Not enough data to show safely/)
        .or(page.getByRole('table', { name: /Daily active \(DAU\), daily, UTC/ }))
        .first(),
    ).toBeAttached();

    await page.getByRole('button', { name: /sign out/i }).click();
    const moderator = await staff('csmtm', 'MODERATOR');
    await signIn(page, moderator);
    const overview = page.getByRole('main');
    const audience = overview.locator('section').filter({
      has: page.getByRole('heading', { name: 'Audience', exact: true }),
    });
    await expect(
      audience.getByText('analytics:metric:read:aggregate', { exact: true }),
    ).toHaveCount(3);
    await expect(audience.getByRole('table')).toHaveCount(0);
    const retention = overview.locator('section').filter({
      has: page.getByRole('heading', { name: 'Retention', exact: true }),
    });
    await expect(
      retention.getByText('analytics:cohort:read:aggregate', { exact: true }),
    ).toBeVisible();
    await expect(retention.getByRole('table')).toHaveCount(0);
  });

  test('an operations admin verifies the audit chain and sees the result', async ({ page }) => {
    // audit:integrity:verify is OPERATIONS_ADMIN's; audit:log:search is not, so the search refuses.
    const operator = await staff('csvfy', 'OPERATIONS_ADMIN');
    await signIn(page, operator);
    await page.goto('/audit');
    await expect(page.getByText('audit:log:search')).toBeVisible();

    await page.getByRole('button', { name: /verify the chain/i }).click();
    await expect(
      page.getByText(/No tampering detected|The chain is broken in/).first(),
    ).toBeVisible({ timeout: 60_000 });
    // headProtected is rendered on every result, pass or fail.
    await expect(
      page.getByText(/chain head is (not )?anchored outside this database/),
    ).toBeVisible();
  });
});
