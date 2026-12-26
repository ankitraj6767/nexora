import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { befriend, tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

/**
 * Host tools on an event: edit, invite friends, appoint and remove a co-host.
 *
 * All four had working endpoints and server actions and no surface — `updateEvent`, `inviteToEvent`,
 * `addCohost` and `removeCohost` were called by nothing.
 */

async function createEvent(
  account: { email: string; password: string },
  title: string,
  overrides: Record<string, unknown> = {},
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
      ...overrides,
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
    const token = await tokenFor(host);
    const before = await apiAs<{ startsAt: string; timezone: string }>(
      token,
      'GET',
      `/api/v1/events/${eventId}`,
    );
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
    const venue = page.locator('main#main').getByText('New venue', { exact: true });
    await expect(venue).toHaveCount(1);
    await expect(venue).toBeVisible();
    const saved = await apiAs<{
      title: string;
      locationName: string;
      startsAt: string;
      timezone: string;
    }>(token, 'GET', `/api/v1/events/${eventId}`);
    expect(saved).toMatchObject({
      title: 'Renamed meetup',
      locationName: 'New venue',
      startsAt: before.startsAt,
      timezone: before.timezone,
    });
  });

  test('a committed lost sparse event edit preserves original precise schedule and privacy, with draft locked for review', async ({
    page,
    context,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic event only',
    );
    const host = await createVerifiedAccount('evlostedit');
    const token = await tokenFor(host);
    const start = new Date(Date.now() + 72 * 3600 * 1000);
    start.setSeconds(37, 0);
    const end = new Date(start.getTime() + 2 * 3600 * 1000);
    end.setSeconds(59, 0);
    const id = await createEvent(host, 'Synthetic original event', {
      visibility: 'PRIVATE',
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
      timezone: 'Asia/Kolkata',
    });
    const path = `/e/${id}/edit`;
    await signIn(page, host);
    await page.goto(path);
    const main = page.locator('main#main');
    const title = main.getByLabel('Name', { exact: true });
    const draft = 'Synthetic changed event title';
    await title.fill(draft);
    const submit = main.getByRole('button', { name: 'Save changes', exact: true });
    let writes = 0;
    await page.route(`**${path}`, async (route) => {
      if (route.request().method() !== 'POST' || !route.request().postData()?.includes(draft)) {
        await route.continue();
        return;
      }
      writes++;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    });
    await submit.click();
    await expect(main.getByRole('alert')).toContainText('We couldn’t confirm your event changes.');
    await expect(title).toHaveValue(draft);
    await expect(submit).toBeDisabled();
    expect(writes).toBe(1);
    const current = await apiAs<{
      title: string;
      startsAt: string;
      endsAt: string;
      timezone: string;
      visibility: string;
      locationName: string;
    }>(token, 'GET', `/api/v1/events/${id}`);
    expect(current).toMatchObject({
      title: draft,
      timezone: 'Asia/Kolkata',
      visibility: 'PRIVATE',
      locationName: 'Old venue',
    });
    expect(Date.parse(current.startsAt)).toBe(start.getTime());
    expect(Date.parse(current.endsAt)).toBe(end.getTime());
    expect(new URL(page.url()).pathname).toBe(path);
    const reviewPromise = context.waitForEvent('page');
    await main
      .getByRole('link', { name: 'Review the event (opens in a new tab)', exact: true })
      .click();
    const review = await reviewPromise;
    await expect(
      review.locator('main#main').getByRole('heading', { name: draft, exact: true }),
    ).toBeVisible();
    await review.close();
    expect(writes).toBe(1);
  });

  test('selected event invitees persist across search and confirmation reports only exact aggregate counts', async ({
    page,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic invite only',
    );
    const host = await createVerifiedAccount('evcountshost'),
      first = await createVerifiedAccount('evcountsfirst'),
      second = await createVerifiedAccount('evcountssecond');
    await befriend(host, first);
    await befriend(host, second);
    const title = `Synthetic aggregate invite ${Date.now()}`;
    const id = await createEvent(host, title);
    await signIn(page, host);
    await page.goto(`/e/${id}`);
    const main = page.locator('main#main');
    const candidates = main.getByRole('list', { name: 'Friends you can invite' });
    await candidates.getByRole('checkbox', { name: new RegExp(first.handle) }).check();
    await main.getByLabel('Find a friend', { exact: true }).fill(second.handle);
    await expect(candidates.getByRole('checkbox')).toHaveCount(1);
    await candidates.getByRole('checkbox', { name: new RegExp(second.handle) }).check();
    const send = main.getByRole('button', { name: 'Invite 2', exact: true });
    await send.click();
    const status = main.getByRole('status').filter({ hasText: 'Invited 2 people.' });
    await expect(status).toHaveCount(1);
    await expect(status).toHaveText('Invited 2 people.');
    await expect(status).not.toContainText(first.handle);
    await expect(status).not.toContainText(second.handle);
    for (const recipient of [first, second]) {
      const token = await tokenFor(recipient);
      const current = await apiAs<{ id: string; viewerInvited: boolean }>(
        token,
        'GET',
        `/api/v1/events/${id}`,
      );
      expect(current).toMatchObject({ id, viewerInvited: true });
    }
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
    await expect(page.getByRole('button', { name: 'Reload event', exact: true })).toBeEnabled();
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

  test('an uncertain co-host stepdown immediately retires stale private joining link and manager controls', async ({
    page,
  }) => {
    test.slow();
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
      'Disposable synthetic event only',
    );
    const host = await createVerifiedAccount('evstephost');
    const friend = await createVerifiedAccount('evstepcohost');
    await befriend(host, friend);
    const hostToken = await tokenFor(host),
      friendToken = await tokenFor(friend);
    const own = await apiAs<{ userId: string }>(friendToken, 'GET', '/api/v1/users/me');
    const join = 'https://example.invalid/disposable-private-join';
    const title = `Synthetic cohost stepdown ${Date.now()}`;
    const id = await createEvent(host, title, {
      visibility: 'FRIENDS',
      online: true,
      onlineUrl: join,
    });
    await apiAs(friendToken, 'POST', `/api/v1/events/${id}/rsvp`, { status: 'INTERESTED' });
    const added = await apiAs<{ cohostIds: string[] }>(
      hostToken,
      'POST',
      `/api/v1/events/${id}/cohosts`,
      { userId: own.userId },
    );
    expect(added.cohostIds).toContain(own.userId);
    const before = await apiAs<{ canManage: boolean; viewerRsvp: string; onlineUrl?: string }>(
      friendToken,
      'GET',
      `/api/v1/events/${id}`,
    );
    expect(before).toMatchObject({ canManage: true, viewerRsvp: 'INTERESTED', onlineUrl: join });
    await signIn(page, friend);
    await page.goto(`/e/${id}`);
    const main = page.locator('main#main');
    await expect(main.getByRole('link', { name: join, exact: true })).toBeVisible();
    const step = main.getByRole('button', { name: 'Step down as co-host', exact: true });
    await expect(step).toBeVisible();
    let writes = 0;
    await page.route(`**/e/${id}`, async (route) => {
      if (
        route.request().method() !== 'POST' ||
        !route.request().postData()?.includes(own.userId)
      ) {
        await route.continue();
        return;
      }
      writes++;
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status()).toBe(200);
      await route.abort('failed');
    });
    await step.click();
    await expect(main.getByRole('alert')).toContainText(
      'We couldn’t confirm whether you stepped down.',
    );
    await expect(main.getByRole('link', { name: join, exact: true })).toHaveCount(0);
    await expect(main.locator(`a[href="${join}"]`)).toHaveCount(0);
    await expect(main.getByRole('link', { name: 'Edit details', exact: true })).toHaveCount(0);
    await expect(step).toHaveCount(0);
    expect(writes).toBe(1);
    const current = await apiAs<{
      canManage: boolean;
      viewerRsvp: string;
      onlineUrl?: string;
      cohostIds: string[];
    }>(friendToken, 'GET', `/api/v1/events/${id}`);
    expect(current).toMatchObject({ canManage: false, viewerRsvp: 'INTERESTED' });
    expect(current.onlineUrl ?? null).toBeNull();
    expect(current.cohostIds).not.toContain(own.userId);
    await main.getByRole('link', { name: 'Reload event', exact: true }).click();
    await expect(main.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(main.getByRole('link', { name: join, exact: true })).toHaveCount(0);
    await expect(main.getByRole('link', { name: 'Edit details', exact: true })).toHaveCount(0);
    await expect(step).toHaveCount(0);
    expect(writes).toBe(1);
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
