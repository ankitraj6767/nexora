import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type Event = {
  id: string;
  hostId: string;
  startsAt: string;
  viewerInvited: boolean;
  viewerRsvp?: string;
};
type EventPage = { items: Event[]; nextCursor: string | null; totalCount: null };

test('native independent event lists traverse tied starts, including an all-answered invitation page, without mixing cursors', async ({
  page,
  browser,
}) => {
  test.slow();
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Disposable synthetic event pagination only',
  );
  const host = await createVerifiedAccount('evownpaging'),
    secondHost = await createVerifiedAccount('evsecondpaging'),
    invitee = await createVerifiedAccount('evinvitepaging');
  await befriend(host, invitee);
  await befriend(secondHost, invitee);
  await befriend(secondHost, host);
  const hostToken = await tokenFor(host),
    secondHostToken = await tokenFor(secondHost),
    inviteeToken = await tokenFor(invitee),
    hostId = await userIdFor(hostToken),
    secondHostId = await userIdFor(secondHostToken),
    inviteeId = await userIdFor(inviteeToken);
  const startsAt = new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
    ids: string[] = [];
  // Native creation allows only 20 events per host per rolling day. Use another legitimate
  // host for the final eleven; your events includes both hosted events and RSVP attendance.
  for (let i = 0; i < 22; i++) {
    const own = i < 11;
    const creatorToken = own ? hostToken : secondHostToken;
    const event = await apiAs<Event>(creatorToken, 'POST', '/api/v1/events', {
      title: `Synthetic own cursor event ${i}`,
      visibility: 'PRIVATE',
      startsAt,
      timezone: 'UTC',
      online: false,
      locationName: 'Synthetic venue',
    });
    expect(event.hostId).toBe(own ? hostId : secondHostId);
    ids.push(event.id);
    const invited = await apiAs<{ invited: string[]; skipped: number }>(
      creatorToken,
      'POST',
      `/api/v1/events/${event.id}/invites`,
      { inviteeIds: own ? [inviteeId] : [inviteeId, hostId] },
    );
    expect(invited.skipped).toBe(0);
    expect([...invited.invited].sort()).toEqual((own ? [inviteeId] : [inviteeId, hostId]).sort());
    if (!own) {
      const attendance = await apiAs<Event>(hostToken, 'POST', `/api/v1/events/${event.id}/rsvp`, {
        status: 'GOING',
      });
      expect(attendance).toMatchObject({
        id: event.id,
        hostId: secondHostId,
        viewerInvited: true,
        viewerRsvp: 'GOING',
      });
    }
  }
  const sorted = [...ids].sort(),
    ownerOrder = [...sorted].reverse();
  const getMine = (position?: string) =>
    apiAs<EventPage>(
      hostToken,
      'GET',
      `/api/v1/events/mine?limit=20${position ? `&cursor=${encodeURIComponent(position)}` : ''}`,
    );
  const getInvites = (position?: string) =>
    apiAs<EventPage>(
      inviteeToken,
      'GET',
      `/api/v1/events/invitations?limit=20${position ? `&cursor=${encodeURIComponent(position)}` : ''}`,
    );
  const mineFirst = await getMine(),
    inviteFirst = await getInvites();
  expect(mineFirst.items.map((e) => e.id)).toEqual(ownerOrder.slice(0, 20));
  expect(inviteFirst.items.map((e) => e.id)).toEqual(sorted.slice(0, 20));
  expect(new Set(mineFirst.items.map((event) => event.startsAt)).size).toBe(1);
  expect(mineFirst.nextCursor).toBeTruthy();
  expect(inviteFirst.nextCursor).toBeTruthy();
  // Native invitation rows remain invitations after a response. The UI filters the already answered
  // rows, so the first page must still offer continuation even though none is unanswered.
  for (const event of inviteFirst.items)
    await apiAs(inviteeToken, 'POST', `/api/v1/events/${event.id}/rsvp`, { status: 'NOT_GOING' });
  const answered = await getInvites();
  expect(answered.items.map((e) => e.id)).toEqual(sorted.slice(0, 20));
  expect(answered.items.every((e) => e.viewerInvited && e.viewerRsvp === 'NOT_GOING')).toBe(true);
  expect(answered.nextCursor).toBeTruthy();

  await signIn(page, host);
  await page.goto('/events');
  const main = page.locator('main#main'),
    own = main.locator('section[aria-labelledby="mine-heading"]'),
    ownRows = own.locator('li[data-own-event-id]');
  const ownIds = () =>
    ownRows.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-own-event-id')));
  await expect.poll(ownIds).toEqual(ownerOrder.slice(0, 20));
  const ownMore = own.getByRole('link', { name: 'More of your events', exact: true }),
    ownHref = await ownMore.getAttribute('href');
  const ownCursor = new URL(ownHref ?? '', page.url()).searchParams.get('mineCursor');
  if (!ownCursor) throw Error('Expected native mine cursor');
  const nextMine = await getMine(ownCursor);
  expect(nextMine.items.map((e) => e.id)).toEqual(ownerOrder.slice(20));
  expect(nextMine.nextCursor).toBeNull();
  await ownMore.click();
  await expect.poll(ownIds).toEqual(ownerOrder.slice(20));
  await expect(own.getByRole('link', { name: 'More of your events', exact: true })).toHaveCount(0);
  await page.goto(
    `/events?mineCursor=${encodeURIComponent(ownCursor)}&inviteCursor=${encodeURIComponent(ownCursor)}`,
  );
  await expect.poll(ownIds).toEqual(ownerOrder.slice(20));
  const wrongInvite = main.locator('section[aria-labelledby="invited-heading"]');
  await expect(
    wrongInvite
      .getByRole('alert')
      .getByText(
        'This older event link is no longer valid. Return to the latest entries for this list.',
        { exact: true },
      ),
  ).toBeVisible();
  await expect(wrongInvite.locator('li[data-invited-event-id]')).toHaveCount(0);
  await wrongInvite.getByRole('link', { name: 'Latest invitations', exact: true }).click();
  await expect.poll(ownIds).toEqual(ownerOrder.slice(20));
  expect(new URL(page.url()).searchParams.get('mineCursor')).toBe(ownCursor);
  expect(new URL(page.url()).searchParams.has('inviteCursor')).toBe(false);
  await own.getByRole('link', { name: 'Your latest events', exact: true }).click();
  await expect.poll(ownIds).toEqual(ownerOrder.slice(0, 20));

  const inviteContext = await browser.newContext();
  try {
    const invitePage = await inviteContext.newPage();
    await signIn(invitePage, invitee);
    await invitePage.goto('/events');
    const invite = invitePage
        .locator('main#main')
        .locator('section[aria-labelledby="invited-heading"]'),
      rows = invite.locator('li[data-invited-event-id]');
    await expect(
      invite.getByText('There are no unanswered invitations on this page.', { exact: true }),
    ).toBeVisible();
    await expect(rows).toHaveCount(0);
    const more = invite.getByRole('link', { name: 'More invitations', exact: true }),
      href = await more.getAttribute('href');
    const cursor = new URL(href ?? '', invitePage.url()).searchParams.get('inviteCursor');
    if (!cursor) throw Error('Expected native invitation cursor');
    const expected = await getInvites(cursor);
    expect(expected.items.map((e) => e.id)).toEqual(sorted.slice(20));
    expect(expected.nextCursor).toBeNull();
    expect(expected.items.every((e) => e.viewerRsvp == null && e.viewerInvited)).toBe(true);
    await more.click();
    await expect
      .poll(() =>
        rows.evaluateAll((items) =>
          items.map((item) => item.getAttribute('data-invited-event-id')),
        ),
      )
      .toEqual(sorted.slice(20));
    await expect(invite.getByRole('link', { name: 'More invitations', exact: true })).toHaveCount(
      0,
    );
    await invite.getByRole('link', { name: 'Latest invitations', exact: true }).click();
    await expect(
      invite.getByText('There are no unanswered invitations on this page.', { exact: true }),
    ).toBeVisible();
    await expect(rows).toHaveCount(0);
  } finally {
    await inviteContext.close();
  }
});
