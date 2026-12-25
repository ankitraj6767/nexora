import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs, eventually } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type Notice = { id: string; category: string; actorId?: string; targetId?: string; read: boolean };

test('a real friend request notification can be marked read and opened in the owning Requests tray', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Requires the isolated synthetic API fixture',
  );

  const sender = await createVerifiedAccount('noticefriendfrom');
  const recipient = await createVerifiedAccount('noticefriendto');
  const senderToken = await tokenFor(sender);
  const recipientToken = await tokenFor(recipient);
  const senderId = await userIdFor(senderToken);
  const recipientId = await userIdFor(recipientToken);

  await signIn(page, sender);
  const main = page.getByRole('main');
  await page.goto(`/u/${recipient.handle}`);
  await main.getByRole('button', { name: 'Add friend', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Requested', exact: true })).toBeVisible();

  // The request event and notification fan-out happen asynchronously. Observe the real owned
  // inbox row rather than seeding it, and retain its exact identity for the read acknowledgement.
  const notices = () =>
    apiAs<Notice[]>(recipientToken, 'GET', '/api/v1/notifications?limit=30&tab=REQUESTS');
  const notice = await eventually(
    async () =>
      (await notices()).find(
        (row) => row.category === 'FRIEND_REQUEST' && row.actorId === senderId,
      ),
    { timeoutMs: 30_000 },
  );
  expect(notice.targetId).toBe(senderId);
  expect(notice.read).toBe(false);

  await page.context().clearCookies({ name: /^nx_[ar]t$/ });
  await signIn(page, recipient);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: /^Notifications/ })
    .click();
  await main
    .getByRole('navigation', { name: 'Notification categories' })
    .getByRole('link', { name: 'Requests', exact: true })
    .click();
  await expect(page).toHaveURL(/\/notifications\?tab=requests$/);

  const row = main.locator(`li[data-track-id="${notice.id}"]`);
  await expect(
    row.getByText(`${sender.displayName} sent you a friend request`, { exact: true }),
  ).toBeVisible();
  const review = row.getByRole('link', { name: 'Review', exact: true });
  await expect(review).toHaveAttribute('href', '/requests');
  await expect(review).toHaveAttribute('aria-describedby', `notification-description-${notice.id}`);
  await row.getByRole('button', { name: 'Mark as read', exact: true }).click();
  await expect
    .poll(async () => (await notices()).find(({ id }) => id === notice.id)?.read)
    .toBe(true);

  await page.goto('/notifications?tab=requests');
  await expect(row.getByRole('button', { name: 'Mark as read', exact: true })).toHaveCount(0);
  await review.click();
  await expect(page).toHaveURL(/\/requests$/);
  const pending = main
    .getByRole('region', { name: 'Friend requests', exact: true })
    .getByRole('listitem')
    .filter({ hasText: `@${sender.handle}` });
  await expect(pending.getByRole('button', { name: 'Accept', exact: true })).toBeVisible();
  await pending.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect
    .poll(async () =>
      (
        await apiAs<{ userId: string }[]>(
          recipientToken,
          'GET',
          `/api/v1/graph/friends/${recipientId}`,
        )
      ).map(({ userId }) => userId),
    )
    .toContain(senderId);
});
