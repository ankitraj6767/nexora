import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs, eventually } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type Notice = { id: string; category: string; targetId?: string; targetType?: string };
type Event = {
  id: string;
  title: string;
  viewerInvited: boolean;
  viewerRsvp?: string;
  state: string;
};

test('private event invitation and cancellation notifications open the current authorized event with truthful copy', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Requires isolated synthetic API fixture',
  );
  const host = await createVerifiedAccount('notieventhost');
  const recipient = await createVerifiedAccount('notieventrecipient');
  await befriend(host, recipient);
  const hostToken = await tokenFor(host);
  const recipientToken = await tokenFor(recipient);
  const recipientId = await userIdFor(recipientToken);
  const title = 'Synthetic notification event ' + Date.now();
  const event = await apiAs<Event>(hostToken, 'POST', '/api/v1/events', {
    title,
    visibility: 'PRIVATE',
    startsAt: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
    timezone: 'UTC',
    online: false,
    locationName: 'Synthetic venue',
  });
  const invitation = await apiAs<{ invited: string[]; skipped: number }>(
    hostToken,
    'POST',
    `/api/v1/events/${event.id}/invites`,
    { inviteeIds: [recipientId] },
  );
  expect(invitation).toEqual({ invited: [recipientId], skipped: 0 });
  const notice = (category: string) =>
    eventually(
      async () =>
        (await apiAs<Notice[]>(recipientToken, 'GET', '/api/v1/notifications?limit=30')).find(
          (row) =>
            row.category === category && row.targetType === 'EVENT' && row.targetId === event.id,
        ),
      { timeoutMs: 30_000 },
    );
  const invited = await notice('EVENT_INVITE');
  expect(await apiAs<Event>(recipientToken, 'GET', `/api/v1/events/${event.id}`)).toMatchObject({
    id: event.id,
    viewerInvited: true,
  });
  await signIn(page, recipient);
  await page.goto('/notifications');
  const main = page.locator('main#main');
  const inviteRow = main.locator(`li[data-track-id="${invited.id}"]`);
  await expect(
    inviteRow.getByText(host.displayName + ' invited you to an event', { exact: true }),
  ).toBeVisible();
  const target = inviteRow.getByRole('link', { name: 'Open event', exact: true });
  await expect(target).toHaveAttribute('href', `/e/${event.id}`);
  await expect(target).toHaveAttribute(
    'aria-describedby',
    `notification-description-${invited.id}`,
  );
  await target.click();
  await expect(page).toHaveURL(new RegExp(`/e/${event.id}$`));
  await expect(main.getByRole('heading', { name: title, exact: true })).toBeVisible();
  expect(
    await apiAs<Event>(recipientToken, 'POST', `/api/v1/events/${event.id}/rsvp`, {
      status: 'GOING',
    }),
  ).toMatchObject({
    id: event.id,
    viewerRsvp: 'GOING',
  });
  const cancelled = await apiAs<Event>(hostToken, 'POST', `/api/v1/events/${event.id}/cancel`, {
    reason: 'Synthetic cancellation',
  });
  expect(cancelled).toMatchObject({ id: event.id, state: 'CANCELLED' });
  const update = await notice('EVENT_REMINDER');
  await page.goto('/notifications');
  const updateRow = main.locator(`li[data-track-id="${update.id}"]`);
  await expect(
    updateRow.getByText('There is an update about an event', { exact: true }),
  ).toBeVisible();
  await expect(updateRow.getByText(/starts soon/i)).toHaveCount(0);
  const openUpdate = updateRow.getByRole('link', { name: 'Open event', exact: true });
  await expect(openUpdate).toHaveAttribute('href', `/e/${event.id}`);
  await openUpdate.click();
  await expect(page).toHaveURL(new RegExp(`/e/${event.id}$`));
  await expect(main.getByRole('alert')).toHaveText('Cancelled by the host: Synthetic cancellation');
});
