import { test, expect, type Page, type Request } from '@playwright/test';
import {
  API_URL,
  createAccount,
  enrolTotp,
  grantRole,
  signIn,
  type StaffAccount,
} from './helpers/staff';

/**
 * The operations screens added on top of the console: announcements, runtime configuration, the
 * dead-letter queue, and the refusals around them — end to end, against the real API.
 *
 * Follows `panels.spec.ts`: `OPERATIONS_ADMIN` is the widest role reachable with an authenticator code and
 * holds `admin:announcement:write`, `config:write` and `admin:dead-letter:*`. `MODERATOR` holds none of the
 * writes and is used for the named refusals.
 *
 * <h2>What is deliberately not exercised</h2>
 * A successful runtime-config write. `PUT /admin/config` is step-up protected, and the step-up prompt needs
 * a fresh TOTP code inside the same console session — reachable, but it changes a live limit on a shared
 * development API. The test instead proves the server's `OUT_OF_BOUNDS` refusal is rendered next to the
 * input, which exercises the whole path up to the handler without changing anything. Replay and discard
 * of a dead letter need a real failed event, which the suite cannot manufacture without breaking a
 * handler; the queue screens are asserted as rendering, and the detail screen when an entry exists.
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

test.describe('announcements', () => {
  test('an operations admin schedules an announcement, edits it and withdraws it', async ({
    page,
  }) => {
    const operator = await staff('csann', 'OPERATIONS_ADMIN');
    await signIn(page, operator);
    await page.getByRole('link', { name: 'Announcements' }).first().click();
    await expect(page.getByRole('heading', { name: 'Announcements', level: 1 })).toBeVisible();
    await expect(page.getByText(NO_ACCESS)).toHaveCount(0);

    /*
     * Scheduled a day ahead and targeted at the admin platform only, so no product viewer is shown a test
     * notice even for the seconds it exists.
     */
    const title = `Playwright notice ${Date.now().toString(36)}`;
    const start = new Date(Date.now() + 86_400_000);
    const pad = (value: number) => String(value).padStart(2, '0');
    const local = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}T${pad(start.getHours())}:${pad(start.getMinutes())}`;

    await page.getByLabel('Title', { exact: true }).fill(title);
    await page
      .getByLabel('Body', { exact: true })
      .fill('Scheduled by the console suite and withdrawn.');
    await page.getByLabel('Admin console', { exact: true }).check();
    await page.getByLabel('Starts', { exact: true }).fill(local);
    // Observe only the real confirmed create. After it resolves the browser must load a fresh
    // document for the new record, not a second create or an incomplete App Router request.
    const listUrl = new URL(page.url());
    const createPosts: Request[] = [];
    const recordCreate = (request: Request) => {
      const url = new URL(request.url());
      if (
        url.origin === listUrl.origin &&
        url.pathname === listUrl.pathname &&
        request.method() === 'POST' &&
        request.headers()['next-action']
      ) {
        createPosts.push(request);
      }
    };
    page.on('request', recordCreate);
    try {
      const [createdDetail] = await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            url.origin === listUrl.origin &&
            /^\/announcements\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(url.pathname) &&
            !url.search &&
            response.request().isNavigationRequest() &&
            response.request().method() === 'GET'
          );
        }),
        confirm(page, 'Publish announcement', 'Schedule'),
      ]);
      expect(createdDetail.status()).toBe(200);
      await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
      expect(new URL(page.url()).pathname).toBe(new URL(createdDetail.url()).pathname);
      await expect(page.getByText('Scheduled', { exact: true }).first()).toBeVisible();
      expect(createPosts).toHaveLength(1);
    } finally {
      page.off('request', recordCreate);
    }

    // A critical notice cannot be dismissible: the control is forced off rather than refused later.
    await page.getByLabel('Critical', { exact: false }).check();
    await expect(page.getByLabel('Viewers can dismiss it')).toBeDisabled();
    await expect(page.getByLabel('Viewers can dismiss it')).not.toBeChecked();
    await page.getByLabel('Info', { exact: false }).check();

    // The server's own field error lands under the end input: an end before the start.
    const before = new Date(start.getTime() - 3_600_000);
    await page
      .getByLabel('Ends', { exact: true })
      .fill(
        `${before.getFullYear()}-${pad(before.getMonth() + 1)}-${pad(before.getDate())}T${pad(before.getHours())}:${pad(before.getMinutes())}`,
      );
    await confirm(page, 'Save changes', 'Save');
    await expect(page.getByText('The end has to be after the start.').first()).toBeVisible();

    await page.getByLabel('Ends', { exact: true }).fill('');
    const editedBody = 'Edited scheduled console fixture before withdrawal.';
    await page.getByLabel('Body', { exact: true }).fill(editedBody);
    await confirm(page, 'Save changes', 'Save');
    await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
    // Confirm the separate read refreshed the actual viewer preview before the next staff action.
    await expect(
      page
        .locator('section')
        .filter({ has: page.getByRole('heading', { name: 'As viewers see it', exact: true }) })
        .getByText(editedBody, { exact: true }),
    ).toBeVisible();

    // Independent native read of this exact disposable announcement; the viewer preview
    // must agree with durable storage, not merely the editor draft.
    const cookies = await page.context().cookies();
    const token = cookies.find((cookie) => cookie.name === 'nxs_at')?.value;
    const device = cookies.find((cookie) => cookie.name === 'nx_did')?.value;
    if (!token || !device) throw new Error('Synthetic bound console session missing');
    const announcementId = new URL(page.url()).pathname.split('/').pop();
    expect(announcementId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
    const independent = await fetch(`${API_URL}/api/v1/admin/announcements/${announcementId}`, {
      redirect: 'error',
      headers: {
        'X-Nexora-Platform': 'web',
        'X-Nexora-App-Version': '0.1.0',
        'X-Nexora-Device-Id': device,
        Authorization: `Bearer ${token}`,
      },
    });
    expect(independent.status).toBe(200);
    expect(await independent.json()).toMatchObject({
      id: announcementId,
      body: editedBody,
      updatedBy: operator.userId,
      status: 'SCHEDULED',
    });

    // Withdraw: disabled until the reason is long enough, then confirmed.
    await page
      .getByLabel(/^Why it is being withdrawn/)
      .fill('Console suite clean-up after the scheduling round trip.');
    const detailUrl = page.url();
    const [detail] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url() === detailUrl &&
          response.request().isNavigationRequest() &&
          response.request().method() === 'GET',
      ),
      confirm(page, /^Withdraw$/, /^Withdraw$/),
    ]);
    expect(detail.status()).toBe(200);
    // The exact document read renders the screen as withdrawn: the editor and withdraw control are gone, because
    // the server refuses to edit a withdrawn announcement.
    await expect(page.getByText('Withdrawn', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  });

  test('a moderator is refused announcements with the permission named', async ({ page }) => {
    const moderator = await staff('csanm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/announcements');
    await expect(page.getByText(NO_ACCESS)).toBeVisible();
    await expect(page.getByText('admin:announcement:write').first()).toBeVisible();
  });
});

test.describe('runtime configuration', () => {
  const settingKey = 'limits.post-body-max-chars';
  test('lists settings with bounds and renders an out-of-bounds refusal next to the value', async ({
    page,
  }) => {
    const operator = await staff('cscfg', 'OPERATIONS_ADMIN');
    await signIn(page, operator);
    await page.getByRole('link', { name: 'Runtime config' }).first().click();
    await expect(page.getByRole('heading', { name: 'Runtime configuration' })).toBeVisible();
    await expect(page.getByText(NO_ACCESS)).toHaveCount(0);

    const firstEdit = page.getByText(/^Edit /).first();
    test.skip((await firstEdit.count()) === 0, 'no overridable settings in this build');
    await expect(page.getByText(/bounds .+–.+ · default/).first()).toBeVisible();

    const row = firstEdit.locator('xpath=ancestor::li[1]');
    await expect(row).toHaveCount(1);
    await firstEdit.click();
    // Far outside any sensible bound for either type; an ISO duration field rejects it as well.
    const value = row.getByLabel(/^New value/);
    await value.fill('999999999999');
    await row.getByLabel(/^Why/).fill('Playwright bound check; the server must refuse this value.');
    await row.getByRole('button', { name: 'Apply value' }).click();
    await page
      .getByRole('dialog')
      .filter({ visible: true })
      .getByRole('button', { name: 'Apply' })
      .click();

    // Either the step-up prompt (the write reached the permission check and wants a fresh factor) or the
    // server's bounds refusal under the input. Both prove the write went to the route; neither changes
    // anything.
    await expect(
      row
        .getByRole('alert')
        .filter({ hasText: /Allowed|between|bounds|at most|at least/i })
        .or(row.getByText('Confirm it’s you'))
        .first(),
    ).toBeVisible();
  });

  test('opens a setting’s history', async ({ page }) => {
    const operator = await staff('cscfh', 'OPERATIONS_ADMIN');
    await signIn(page, operator);
    await page.goto('/config');
    const main = page.getByRole('main');
    const row = main.getByRole('listitem').filter({
      has: page.getByText(settingKey, { exact: true }),
    });
    await expect(row).toHaveCount(1);
    // The sidebar also has “Moderation history”; follow only this setting’s exact link.
    const history = row.getByRole('link', { name: 'History', exact: true });
    await expect(history).toHaveAttribute('href', `/config/${settingKey}`);
    await history.click();
    await expect(page).toHaveURL((url) => url.pathname === `/config/${settingKey}`);
    await expect(
      main.getByRole('heading', { level: 1, name: settingKey, exact: true }),
    ).toBeVisible();
    await expect(
      main.getByRole('heading', { level: 2, name: 'History', exact: true }),
    ).toBeVisible();
    await expect(
      main
        .getByText('No changes were returned on this history page.', { exact: true })
        .or(main.getByRole('table', { name: `Changes to ${settingKey}`, exact: true })),
    ).toBeVisible();
  });

  test('a moderator can read settings and is refused a write with the permission named', async ({
    page,
  }) => {
    const moderator = await staff('cscfm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/config');
    await expect(page.getByText(NO_ACCESS)).toHaveCount(0);
    const main = page.getByRole('main');
    const row = main.getByRole('listitem').filter({
      has: page.getByText(settingKey, { exact: true }),
    });
    await expect(row).toHaveCount(1);
    await row.getByText(`Edit ${settingKey}`, { exact: true }).click();
    // A different in-bounds value enables Apply, but the moderator must not be able to save it.
    const value = row.getByLabel(/^New value/);
    await value.fill((await value.inputValue()) === '5000' ? '5001' : '5000');
    await row.getByLabel(/^Why/).fill('Should be refused: moderators cannot write configuration.');
    await row.getByRole('button', { name: /Apply value/ }).click();
    await page
      .getByRole('dialog')
      .filter({ visible: true })
      .getByRole('button', { name: 'Apply' })
      .click();
    await expect(row.getByRole('alert').filter({ hasText: 'config:write' })).toBeVisible();
  });
});

test.describe('dead-letter queue', () => {
  test('an operations admin sees the summary and the entries, and can open one', async ({
    page,
  }) => {
    const operator = await staff('csdlq', 'OPERATIONS_ADMIN');
    await signIn(page, operator);
    await page.getByRole('link', { name: 'Dead-letter queue' }).first().click();
    await expect(page.getByRole('heading', { name: 'Dead-letter queue' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Unresolved' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Entries' })).toBeVisible();
    await expect(page.getByText(NO_ACCESS)).toHaveCount(0);

    // The status filter round-trips through the URL.
    await page.getByLabel('Status', { exact: true }).selectOption('ALL');
    await page.getByRole('button', { name: 'Filter' }).click();
    await expect(page).toHaveURL(/status=ALL/);

    const entry = page
      .getByRole('table', { name: 'Dead-letter entries' })
      .getByRole('link')
      .first();
    test.skip((await entry.count()) === 0, 'the dead-letter queue is empty in this deployment');
    await entry.click();
    await expect(page.getByRole('heading', { name: 'Failure' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Payload' })).toBeVisible();
  });

  test('a moderator is refused the queue with the permission named', async ({ page }) => {
    const moderator = await staff('csdlm', 'MODERATOR');
    await signIn(page, moderator);
    await page.goto('/dead-letters');
    await expect(page.getByText(NO_ACCESS).first()).toBeVisible();
    await expect(page.getByText('admin:dead-letter:read').first()).toBeVisible();
  });
});

test.describe('review screens', () => {
  test('security review, approvals and data requests refuse or render per role', async ({
    page,
  }) => {
    // OPERATIONS_ADMIN holds security:alert:read but none of the approval or data-request permissions.
    const operator = await staff('csrev', 'OPERATIONS_ADMIN');
    await signIn(page, operator);

    await page.goto('/security');
    await expect(page.getByRole('heading', { name: 'Summary' })).toBeVisible();
    await expect(page.getByText(NO_ACCESS)).toHaveCount(0);

    await page.goto('/approvals');
    await expect(page.getByText(NO_ACCESS).first()).toBeVisible();

    await page.goto('/data-requests');
    await expect(page.getByText('admin:data-request:execute').first()).toBeVisible();

    await page.goto('/moderation-history');
    await expect(page.getByText('audit:log:search').first()).toBeVisible();
  });
});
