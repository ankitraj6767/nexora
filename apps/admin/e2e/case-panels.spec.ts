import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  API_URL,
  clearRateLimits,
  createAccount,
  enrolTotp,
  grantRole,
  signIn,
  sql,
  type StaffAccount,
} from './helpers/staff';

/**
 * The case page's panels — reported content, reviewer notes, the private-message panel — plus the
 * server-side queue filters and the account screen's reports panel, end to end against the real API.
 *
 * Follows `moderation-browse.spec.ts`. Content cases use an account target (`PROFILE`), filed through the
 * product's report route, because that needs no content fixture. The message case is inserted directly,
 * the way `grantRole` inserts a grant: building a real conversation and report through the product would
 * test messaging, not this panel. Its target id resolves to no message, so the read ends in the server's
 * `404` — which still exercises every guard in front of it (permission, justification, step-up, case type,
 * assignment) and the console's handling of the answer.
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
  const dialog = page.getByRole('dialog').filter({ visible: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: action }).click();
}

/** Files a report against an account as an ordinary user and returns the case it joined. */
async function reportAccount(reporterToken: string, subjectUserId: string): Promise<string> {
  clearRateLimits();
  const response = await fetch(`${API_URL}/api/v1/reports`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
      Authorization: `Bearer ${reporterToken}`,
    },
    body: JSON.stringify({ reason: 'SPAM', targetType: 'USER', targetId: subjectUserId }),
  });
  if (response.status !== 201) {
    throw new Error(`report failed: ${response.status} ${await response.text()}`);
  }
  const body = (await response.json()) as { caseId: string };
  return body.caseId;
}

/** A MESSAGE case from a participant's report, as intake would leave it. */
function insertMessageCase(subjectUserId: string, reporterUserId: string): string {
  const caseId = randomUUID();
  const messageId = randomUUID();
  sql(`INSERT INTO moderation_case (id, reason, severity, queue_name, status, subject_user_id, target_type,
         target_id, source_type, sla_deadline, minimum_role, created_at)
       VALUES ('${caseId}', 'HARASSMENT_OR_BULLYING', 3, 'SEV_STANDARD', 'OPEN', '${subjectUserId}', 'MESSAGE',
         '${messageId}', 'USER_REPORT', now() + interval '1 day', 'MODERATOR', now() - interval '1 hour')`);
  sql(`INSERT INTO moderation_report (id, case_id, reporter_id, reason, target_type, target_id, target_user_id,
         created_at)
       VALUES ('${randomUUID()}', '${caseId}', '${reporterUserId}', 'HARASSMENT_OR_BULLYING', 'MESSAGE',
         '${messageId}', '${subjectUserId}', now() - interval '30 minutes')`);
  return caseId;
}

/** Assigns a case to a reviewer with a live lock, as a claim would. */
function claimFor(caseId: string, reviewer: StaffAccount): void {
  sql(`UPDATE moderation_case SET assignee_id = '${reviewer.userId}', locked_at = now(),
         lock_expires_at = now() + interval '20 minutes', lock_token = '${randomUUID()}', status = 'IN_REVIEW'
       WHERE id = '${caseId}'`);
}

test.describe('case page: reported content', () => {
  test('a moderator reveals the reported content with a reason that names the case', async ({
    page,
  }) => {
    const { account: subject } = await createAccount('cscps');
    const { accessToken: reporterToken } = await createAccount('cscpr');
    const caseId = await reportAccount(reporterToken, subject.userId);

    const moderator = await staff('cscpm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto(`/cases/${caseId}`);

    await expect(page.getByRole('heading', { name: 'Reported content' })).toBeVisible();
    // Not fetched with the page: nothing is shown until the reviewer asks.
    await expect(page.getByRole('heading', { name: 'Snapshot' })).toHaveCount(0);
    await expect(page.getByLabel('Reason for reading it')).toHaveValue(
      `Reviewing case ${caseId} before deciding it`,
    );
    await page.getByRole('button', { name: 'Show reported content' }).click();

    await expect(page.getByRole('heading', { name: 'Snapshot' })).toBeVisible();
    await expect(page.getByText(subject.handle, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Media' })).toBeVisible();
    await expect(page.getByText('No media on this target, or none still live.')).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: 'recorded in the audit trail' }),
    ).toBeVisible();

    // Not a message case, so there is no message panel at all.
    await expect(page.getByRole('heading', { name: 'Reported messages' })).toHaveCount(0);
  });

  test('a custom reason must meet the server minimum before the read can be sent', async ({
    page,
  }) => {
    const { account: subject } = await createAccount('cscqs');
    const { accessToken: reporterToken } = await createAccount('cscqr');
    const caseId = await reportAccount(reporterToken, subject.userId);

    const moderator = await staff('cscqm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto(`/cases/${caseId}`);
    await page
      .getByLabel('Reason for reading it')
      .selectOption({ label: 'Something else (write it below)' });
    const show = page.getByRole('button', { name: 'Show reported content' });
    await expect(show).toBeDisabled();
    await page.getByLabel(/Your reason/).fill('too short');
    await expect(show).toBeDisabled();
    await page.getByLabel(/Your reason/).fill('Second look requested in ticket 7730 by the lead.');
    await expect(show).toBeEnabled();
  });
});

test.describe('case page: release claim', () => {
  test('the queue is reached after the claim is actually released', async ({ page }) => {
    const { account: subject } = await createAccount('cscrs');
    const { accessToken: reporterToken } = await createAccount('cscrr');
    const caseId = await reportAccount(reporterToken, subject.userId);
    const moderator = await staff('cscrm', 'MODERATOR');
    claimFor(caseId, moderator);

    await signIn(page, moderator);
    await page.goto(`/cases/${caseId}`);
    await page.getByRole('button', { name: 'Release claim' }).click();
    await expect(page).toHaveURL(/\/queues$/);
    expect(
      sql(`SELECT status FROM moderation_case WHERE id = '${caseId}' AND assignee_id IS NULL`),
    ).toBe('OPEN');
  });

  test('a stale assignment is explained on the case instead of silently navigating away', async ({
    page,
  }) => {
    const { account: subject } = await createAccount('cscls');
    const { accessToken: reporterToken } = await createAccount('csclr');
    const caseId = await reportAccount(reporterToken, subject.userId);
    const moderator = await staff('csclm', 'MODERATOR');
    claimFor(caseId, moderator);

    await signIn(page, moderator);
    await page.goto(`/cases/${caseId}`);
    const release = page.getByRole('button', { name: 'Release claim' });
    await expect(release).toBeVisible();
    // Another tab has released the claim since this page rendered.
    sql(`UPDATE moderation_case SET assignee_id = NULL, locked_at = NULL,
         lock_expires_at = NULL, lock_token = NULL, status = 'OPEN' WHERE id = '${caseId}'`);
    await release.click();
    await expect(
      page.getByRole('alert').filter({ hasText: /isn't assigned to you/ }),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/cases/${caseId}$`));
    await expect(release).toBeDisabled();
    await page.getByRole('button', { name: 'Reload case' }).click();
    await expect(release).toHaveCount(0);
  });
});

test.describe('case page: notes', () => {
  test('a moderator adds a note, sees it attributed, and is told notes are permanent', async ({
    page,
  }) => {
    const { account: subject } = await createAccount('cscns');
    const { accessToken: reporterToken } = await createAccount('cscnr');
    const caseId = await reportAccount(reporterToken, subject.userId);

    const moderator = await staff('cscnm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto(`/cases/${caseId}`);

    await expect(page.getByRole('heading', { name: 'Notes' })).toBeVisible();
    await expect(page.getByText('No notes yet.')).toBeVisible();
    await expect(page.getByText(/Notes\s+cannot be edited or deleted/)).toBeVisible();

    const add = page.getByRole('button', { name: 'Add note' });
    await page.getByLabel('Add a note').fill('ok');
    await expect(add).toBeDisabled();

    const body = 'Checked the linked ticket: same pattern as last week, holding for a senior.';
    await page.getByLabel('Add a note').fill(body);
    await add.click();
    await expect(page.getByRole('status').filter({ hasText: 'Note added' })).toBeVisible();

    const notes = page.getByRole('list', { name: 'Case notes, oldest first' });
    await expect(notes.getByText(body)).toBeVisible();
    await expect(notes.getByText('You', { exact: true })).toBeVisible();
    // No edit or delete control exists for a note.
    await expect(notes.getByRole('button')).toHaveCount(0);
  });
});

test.describe('case page: private messages', () => {
  test('the message panel replaces the content panel and needs the case claimed', async ({
    page,
  }) => {
    const { account: subject } = await createAccount('cscms');
    const { account: reporter } = await createAccount('cscmr');
    const caseId = insertMessageCase(subject.userId, reporter.userId);

    const moderator = await staff('cscmm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto(`/cases/${caseId}`);

    await expect(page.getByRole('heading', { name: 'Reported messages' })).toBeVisible();
    // Messages never go through the content lookup, so its panel is not offered on a message case.
    await expect(page.getByRole('heading', { name: 'Reported content' })).toHaveCount(0);
    await expect(page.getByText('Claim this case to read the reported message.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Read reported messages' })).toHaveCount(0);
  });

  test('the reviewer holding the case sees the notice and reaches the server with a reason', async ({
    page,
  }) => {
    const { account: subject } = await createAccount('csctm');
    const { account: reporter } = await createAccount('csctr');
    const caseId = insertMessageCase(subject.userId, reporter.userId);

    const moderator = await staff('csctv', 'MODERATOR');
    claimFor(caseId, moderator);
    await signIn(page, moderator);
    await page.goto(`/cases/${caseId}`);

    await expect(page.getByText(/never anything sent after the report/)).toBeVisible();
    await expect(page.getByLabel('Reason for reading them')).toHaveValue(
      `Reviewing the reported message on case ${caseId}`,
    );
    await confirm(page, 'Read reported messages', 'Read and record');

    // A fresh sign-in satisfies the step-up; if the server asks anyway, the prompt appears instead.
    // The fixture's message does not exist, so the answer is the server's not-found — and no message
    // list is rendered.
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: /no longer available|not found/i })
        .or(page.getByRole('group', { name: 'Confirm it’s you' })),
    ).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Messages around the reported message, oldest first' }),
    ).toHaveCount(0);
  });

  test('a role without the message permission is told which permission it needs', async ({
    page,
  }) => {
    const { account: subject } = await createAccount('cscus');
    const { account: reporter } = await createAccount('cscur');
    const caseId = insertMessageCase(subject.userId, reporter.userId);

    // SUPPORT reads cases but never holds moderation:message:read:case.
    const support = await staff('cscup', 'SUPPORT');
    await signIn(page, support);
    await page.goto(`/cases/${caseId}`);
    const panel = page.locator('section', {
      has: page.getByRole('heading', { name: 'Reported messages', exact: true }),
    });
    const casePanel = page.locator('section', {
      has: page.getByRole('heading', { name: 'Case', exact: true }),
    });
    // Either the case itself is unavailable to SUPPORT, or the message panel names the permission.
    // A global route announcer is not evidence that either panel denied access.
    await expect(
      panel
        .getByText('moderation:message:read:case', { exact: true })
        .or(casePanel.getByText(NO_ACCESS))
        .or(casePanel.getByRole('alert').filter({ hasText: /\S/ })),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Read reported messages' })).toHaveCount(0);
    await expect(
      page.getByRole('list', { name: 'Messages around the reported message, oldest first' }),
    ).toHaveCount(0);
  });
});

test.describe('queue filters', () => {
  test('filters are sent to the server and a bad value is its 400, shown in the panel', async ({
    page,
  }) => {
    const senior = await staff('csqfs', 'SENIOR_MODERATOR');
    await signIn(page, senior);

    await page.goto('/queues?queue=SEV_STANDARD&severity=5&language=hi&only=OVERDUE');
    await expect(page.getByRole('heading', { name: 'SEV_STANDARD — open cases' })).toBeVisible();
    await expect(page.getByLabel('Subject language')).toHaveValue('hi');
    await expect(
      page
        .getByText(
          'Filtered by the server across the whole queue within cases available to you, in claim order.',
          {
            exact: true,
          },
        )
        .or(
          page.getByText(
            'Filtered by the server across the whole queue within cases available to you. Cases opened before language and country were recorded match neither.',
            { exact: true },
          ),
        ),
    ).toBeVisible();

    await page.goto('/queues?queue=SEV_STANDARD&language=hindi');
    await expect(page.getByRole('alert').filter({ hasText: /language code/ })).toBeVisible();
  });

  test('the country filter needs users:pii:read:case', async ({ page }) => {
    const moderator = await staff('csqfm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/queues?queue=SEV_STANDARD&country=IN');
    await expect(page.getByText(NO_ACCESS)).toBeVisible();
    await expect(page.getByText(/users:pii:read:case/).first()).toBeVisible();
  });
});

test.describe('account screen: reports against the account', () => {
  test('the list loads on request and shows metadata only', async ({ page }) => {
    const { account: subject } = await createAccount('csurs');
    const { accessToken: reporterToken } = await createAccount('csurr');
    const caseId = await reportAccount(reporterToken, subject.userId);

    const moderator = await staff('csurm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto(`/users/${subject.userId}`);

    await expect(page.getByRole('heading', { name: 'Reports against this account' })).toBeVisible();
    await expect(
      page.getByRole('table', { name: `Reports against @${subject.handle}` }),
    ).toHaveCount(0);
    await page.getByRole('button', { name: `Show reports against @${subject.handle}` }).click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === `/users/${subject.userId}` && url.searchParams.get('reports') === 'show',
    );

    const table = page.getByRole('table', { name: `Reports against @${subject.handle}` });
    await expect(table).toBeVisible();
    await expect(table.getByText('Spam').first()).toBeVisible();
    await expect(table.locator(`a[href="/cases/${caseId}"]`)).toBeVisible();
    // No reporter column: who reported is never shown.
    await expect(table.getByRole('columnheader', { name: /reporter/i })).toHaveCount(0);
  });
});
