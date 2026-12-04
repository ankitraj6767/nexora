import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { befriend, tokenFor } from './helpers/graph';

/**
 * Host tools on an event: edit, invite friends, appoint and remove a co-host.
 *
 * All four had working endpoints and server actions and no surface — `updateEvent`, `inviteToEvent`,
 * `addCohost` and `removeCohost` were called by nothing.
 */

async function createEvent(
  account: { email: string; password: string },
  title: string,
): Promise<string> {
  const token = await tokenFor(account);
  const response = await fetch(`${API_URL}/api/v1/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
    },
    body: JSON.stringify({
      title,
      visibility: 'FRIENDS',
      startsAt: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
      timezone: 'Asia/Kolkata',
      online: false,
      locationName: 'Old venue',
    }),
  });
  const raw = await response.text();
  expect(response.status, raw).toBe(201);
  return (JSON.parse(raw) as { id: string }).id;
}

test.describe('event hosting', () => {
  test('the host edits the details, including the venue', async ({ page }) => {
    const host = await createVerifiedAccount('evhostedit');
    const eventId = await createEvent(host, 'Original title');
    await signIn(page, host);

    await page.goto(`/e/${eventId}`);
    await page.getByRole('link', { name: 'Edit details' }).click();
    await expect(page.getByRole('heading', { name: 'Edit event' })).toBeVisible();

    await page.getByLabel('Name', { exact: true }).fill('Renamed meetup');
    // The venue is the field that silently did nothing without `relocate`; this proves it is sent.
    await page.getByLabel('Where (optional)', { exact: true }).fill('New venue');
    await page.getByRole('button', { name: 'Save changes' }).click();

    await page.waitForURL(`**/e/${eventId}`);
    await expect(page.getByRole('heading', { name: 'Renamed meetup', level: 1 })).toBeVisible();
    await expect(page.getByText('New venue')).toBeVisible();
  });

  test('a committed invite whose response is lost cannot be sent again without reloading', async ({
    page,
    browser,
  }) => {
    test.slow();
    // Deliberately drop only the delivery of the real server action response, not the request.
    // This case must never create accounts or send invitations against an external environment.
    const isLoopback = (value: string) =>
      ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname);
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) || !isLoopback(API_URL),
      'Local synthetic API only',
    );

    const host = await createVerifiedAccount('evlosthost');
    const friend = await createVerifiedAccount('evlostfriend');
    await befriend(host, friend);
    const eventId = await createEvent(host, `Lost invite receipt ${Date.now()}`);
    await signIn(page, host);
    await page.goto(`/e/${eventId}`);
    expect(isLoopback(page.url())).toBe(true);

    let actions = 0;
    let upstreamStatus: number | undefined;
    const actionUrl = new URL(page.url()).pathname;
    await page.route(
      (url) => url.pathname === actionUrl,
      async (route) => {
        const request = route.request();
        if (request.method() !== 'POST' || !request.headers()['next-action']) {
          await route.continue();
          return;
        }
        actions += 1;
        if (actions === 1) {
          const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
          upstreamStatus = response.status();
          await response.dispose();
        }
        await route.abort('failed');
      },
    );

    const choice = page.getByRole('list', { name: 'Friends you can invite' }).getByRole('checkbox');
    await expect(choice).toHaveCount(1);
    await choice.check();
    const send = page.getByRole('button', { name: /^Invite 1$/ });
    await send.click();
    const inviteAlert = page.getByRole('alert').filter({ hasText: /Some invitations may/ });
    await expect(inviteAlert).toBeVisible();
    await expect(inviteAlert).toContainText('Some invitations may already have been sent');
    expect(upstreamStatus).toBe(200);
    expect(actions).toBe(1);
    await expect(choice).toBeChecked();
    await expect(choice).toBeDisabled();
    await expect(send).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Reload event', exact: true })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /invited 1 person/i })).toHaveCount(0);

    const friendContext = await browser.newContext();
    try {
      const friendPage = await friendContext.newPage();
      await signIn(friendPage, friend);
      await friendPage.goto(`/e/${eventId}`);
      const invite = friendPage.getByRole('main').getByText('You were invited', { exact: true });
      await expect(invite).toBeVisible();
    } finally {
      await friendContext.close();
    }
    expect(actions).toBe(1);
  });

  test('the host invites a friend, and a friend who answers can be made co-host', async ({
    browser,
  }) => {
    test.slow();
    const host = await createVerifiedAccount('evhostinv');
    const friend = await createVerifiedAccount('evfriend');
    await befriend(host, friend);
    const eventId = await createEvent(host, `Invite test ${Date.now()}`);

    const hostContext = await browser.newContext();
    const friendContext = await browser.newContext();
    try {
      const hostPage = await hostContext.newPage();
      const friendPage = await friendContext.newPage();
      await signIn(hostPage, host);
      await signIn(friendPage, friend);

      // ---- invite
      await hostPage.goto(`/e/${eventId}`);
      const invites = hostPage.getByRole('list', { name: 'Friends you can invite' });
      await invites.getByRole('checkbox').first().check();
      await hostPage.getByRole('button', { name: /^Invite 1$/ }).click();
      await expect(
        hostPage.getByRole('status').filter({ hasText: /invited 1 person/i }),
      ).toBeVisible();

      // ---- the friend sees the invitation and answers
      await friendPage.goto(`/e/${eventId}`);
      const friendEvent = friendPage.getByRole('main');
      await expect(friendEvent.getByText('You were invited', { exact: true })).toBeVisible();
      await friendPage.getByRole('button', { name: 'Going', exact: true }).click();
      // aria-pressed is optimistic; a reload shows what the server recorded, which is what the host reads.
      await expect(async () => {
        await friendPage.reload();
        await expect(friendEvent.getByText(/^2 going$/)).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 20_000 });

      // ---- co-host appointment, then removal
      await hostPage.reload();
      const makeCohost = hostPage.getByRole('button', { name: /^Make co-host:/ });
      await expect(makeCohost).toBeVisible();
      await makeCohost.click();
      await expect(hostPage.getByText('Co-host', { exact: true })).toBeVisible();
      await expect(hostPage.getByText(/with 1 co-host/)).toBeVisible();

      await friendPage.reload();
      await expect(
        friendEvent.getByText('You’re a co-host of this event.', { exact: true }),
      ).toBeVisible();

      await hostPage.getByRole('button', { name: /^Remove co-host:/ }).click();
      await expect(hostPage.getByRole('button', { name: /^Make co-host:/ })).toBeVisible();
      await expect(hostPage.getByText(/with 1 co-host/)).toHaveCount(0);

      await friendPage.reload();
      await expect(
        friendEvent.getByText('You’re a co-host of this event.', { exact: true }),
      ).toHaveCount(0);
      await hostPage.getByRole('button', { name: /^Make co-host:/ }).click();
      await expect(hostPage.getByText('Co-host', { exact: true })).toBeVisible();
      await expect(hostPage.getByText(/with 1 co-host/)).toBeVisible();
      await friendPage.reload();
      await friendEvent.getByRole('button', { name: 'Step down as co-host', exact: true }).click();
      await expect(
        friendEvent.getByRole('button', { name: 'Step down as co-host', exact: true }),
      ).toHaveCount(0);
      await expect(
        friendEvent.getByText('You’re a co-host of this event.', { exact: true }),
      ).toHaveCount(0);
      await hostPage.reload();
      await expect(hostPage.getByRole('button', { name: /^Make co-host:/ })).toBeVisible();
      await expect(hostPage.getByText(/with 1 co-host/)).toHaveCount(0);
    } finally {
      await hostContext.close();
      await friendContext.close();
    }
  });
});
