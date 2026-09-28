import { test, expect, type Page } from '@playwright/test';
import {
  API_URL,
  clearRateLimits,
  createAccount,
  enrolTotp,
  grantRole,
  signIn,
  type StaffAccount,
} from './helpers/staff';

/**
 * The moderation browse screens: the report browser, content lookup with staff-raised cases, and the
 * decision list on moderation history — end to end, against the real API.
 *
 * Follows `panels.spec.ts`. `MODERATOR` holds `reports:report:read:any`, `moderation:case:read`,
 * `posts:post:read:case`, `admin:user:read` and `moderation:case:create`, so it is the role that renders
 * everything here. `OPERATIONS_ADMIN` holds none of them and is used for the named refusals.
 *
 * Content lookups use an account target (`PROFILE`), because it needs no content fixture: a freshly
 * registered account is enough, and `admin:user:read` — the per-type read an account target adds — is
 * `MODERATOR`'s.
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
  await expect(dialog).toBeHidden();
}

/** Files a report against an account as an ordinary user, through the product route. */
async function reportAccount(reporterToken: string, subjectUserId: string): Promise<void> {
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
}

const JUSTIFICATION = 'Checking the account named in support ticket 5521.';

test.describe('report browser', () => {
  test('a moderator filters reports and follows a row to the content lookup', async ({ page }) => {
    const { account: subject } = await createAccount('csrps');
    const { accessToken: reporterToken } = await createAccount('csrpr');
    await reportAccount(reporterToken, subject.userId);

    const moderator = await staff('csrpm', 'MODERATOR');
    await signIn(page, moderator);
    await page.getByRole('link', { name: 'Reports', exact: true }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible();
    await expect(page.getByText(NO_ACCESS)).toHaveCount(0);

    // The filters are the server's closed sets; the reason list comes from GET /reports/reasons.
    await page.getByLabel('Status', { exact: true }).selectOption('OPEN');
    await page.getByLabel('Reason', { exact: true }).selectOption('SPAM');
    await page.getByLabel('Target type', { exact: true }).selectOption('PROFILE');
    await page.getByRole('button', { name: 'Filter' }).click();
    await expect(page).toHaveURL(/status=OPEN/);
    await expect(page).toHaveURL(/reason=SPAM/);
    await expect(page).toHaveURL(/targetType=PROFILE/);

    // Newest first, so the report just filed is on the first page; its target links to the lookup.
    const targetLink = page.locator(
      `a[href="/content?targetType=PROFILE&targetId=${subject.userId}"]`,
    );
    await expect(targetLink.first()).toBeVisible();
    await targetLink.first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Content lookup' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Cases about this target' })).toBeVisible();
    // The report opened a case on the account, and cases-by-target lists it.
    await expect(
      page.getByRole('table', { name: 'Cases about this target' }).getByRole('link').first(),
    ).toBeVisible();
  });

  test('the report browser is refused with the permission named', async ({ page }) => {
    const operator = await staff('csrpo', 'OPERATIONS_ADMIN');
    await signIn(page, operator);
    await page.goto('/reports');
    await expect(page.getByText(NO_ACCESS)).toBeVisible();
    await expect(page.getByText('reports:report:read:any').first()).toBeVisible();
  });
});

test.describe('content lookup', () => {
  test('the read waits for a justification and is refused without the permission', async ({
    page,
  }) => {
    const { account: subject } = await createAccount('csclr');

    // Missing justification: the read cannot be sent until the reason meets the server's minimum.
    const moderator = await staff('csclm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto(`/content?targetType=PROFILE&targetId=${subject.userId}`);
    const read = page.getByRole('button', { name: 'Read content and record' });
    await expect(read).toBeDisabled();
    await expect(page.getByText('20 more character(s) needed.')).toBeVisible();
    await page.getByLabel(/Why you need to see it/).fill('too short');
    await expect(read).toBeDisabled();
    await page.getByRole('button', { name: /sign out/i }).click();

    // Missing permission: OPERATIONS_ADMIN holds neither the content read nor the case read, and both
    // refusals name what is needed.
    const operator = await staff('csclo', 'OPERATIONS_ADMIN');
    await signIn(page, operator);
    await page.goto(`/content?targetType=PROFILE&targetId=${subject.userId}`);
    await expect(page.getByText('moderation:case:read').first()).toBeVisible();
    await page.getByLabel(/Why you need to see it/).fill(JUSTIFICATION);
    await page.getByRole('button', { name: 'Read content and record' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'posts:post:read:case' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Snapshot' })).toHaveCount(0);
  });

  test('a moderator reads a snapshot and opens a case, then gets the existing one back', async ({
    page,
  }) => {
    const { account: subject } = await createAccount('cscls');
    const moderator = await staff('csclr', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto(`/content?targetType=PROFILE&targetId=${subject.userId}`);

    await page.getByLabel(/Why you need to see it/).fill(JUSTIFICATION);
    await page.getByRole('button', { name: 'Read content and record' }).click();
    await expect(page.getByRole('heading', { name: 'Snapshot' })).toBeVisible();
    // An account target shows handle, display name, state and the staff flag — nothing else.
    await expect(page.getByText(subject.handle, { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Active safety label' })).toBeVisible();
    await expect(page.getByText('None. The content is not labelled.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Open cases' })).toBeVisible();

    // MODERATOR holds moderation:case:create, so the form is offered.
    await expect(page.getByRole('heading', { name: 'Open a case' })).toBeVisible();
    const openCase = page.getByRole('button', { name: 'Open case' });
    await expect(openCase).toBeDisabled();
    await page.getByLabel('Reason', { exact: true }).selectOption('SPAM');
    await page
      .getByLabel(/Why this needs review/)
      .fill('Bulk follow-and-unfollow pattern seen in ticket 5521.');
    await confirm(page, 'Open case', 'Open case');
    await expect(page.getByText('New case created')).toBeVisible();
    await expect(page.getByRole('link', { name: /^Open case / })).toHaveAttribute(
      'href',
      /^\/cases\/[0-9a-f-]{36}$/,
    );

    // The same target again: the server returns the open case instead of creating a second.
    await page
      .getByLabel(/Why this needs review/)
      .fill('Second note on the same pattern, for the reviewer.');
    await confirm(page, 'Open case', 'Open case');
    await expect(page.getByText('Existing open case returned')).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: 'no new case was created' }),
    ).toBeVisible();
  });
});

test.describe('moderation history', () => {
  test('a moderator reads the decision list and is refused only the audit-trail panel', async ({
    page,
  }) => {
    const moderator = await staff('cshim', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/moderation-history');
    await expect(page.getByRole('heading', { name: 'Decisions' })).toBeVisible();
    // Exactly one refusal on the page: the audit-trail panel. The decision list is moderation:case:read.
    await expect(page.getByText(NO_ACCESS)).toHaveCount(1);
    await expect(page.getByText('audit:log:search').first()).toBeVisible();

    await page.getByLabel('Only decisions I made').check();
    await page.getByRole('button', { name: 'Filter' }).first().click();
    await expect(page).toHaveURL(/mine=1/);
    await expect(page.getByText(NO_ACCESS)).toHaveCount(1);
  });
});
