import { expect, test, type Page } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type PendingRequest = { requestId: string; userId: string };
type Friend = { userId: string };

async function sendTo(page: Page, recipientHandle: string) {
  await page.goto(`/u/${recipientHandle}`);
  const profile = page.getByRole('main');
  const add = profile.getByRole('button', { name: 'Add friend', exact: true });
  await expect(add).toBeVisible();
  await add.click();
  await expect(profile.getByRole('button', { name: 'Requested', exact: true })).toBeVisible();

  // A subsequent reader must see the persisted request, not only the component's local state.
  await page.goto('/requests');
  const sent = page.getByRole('region', { name: 'Sent', exact: true });
  const row = sent.getByRole('listitem').filter({ hasText: `@${recipientHandle}` });
  await expect(row.getByRole('button', { name: 'Withdraw', exact: true })).toBeVisible();
}

/**
 * P0 core social journey. Account creation and read-only relationship checks use the real fixture
 * API; each request and each decision must originate from the visible web controls, with no mocks.
 */
test('friend requests can be sent, accepted and privately declined', async ({ page }) => {
  test.slow();
  const recipient = await createVerifiedAccount('friendrecipient');
  const accepted = await createVerifiedAccount('friendaccept');
  const declined = await createVerifiedAccount('frienddecline');

  const recipientToken = await tokenFor(recipient);
  const acceptedToken = await tokenFor(accepted);
  const declinedToken = await tokenFor(declined);
  const recipientId = await userIdFor(recipientToken);
  const acceptedId = await userIdFor(acceptedToken);
  const declinedId = await userIdFor(declinedToken);

  await signIn(page, accepted);
  await sendTo(page, recipient.handle);
  await page.context().clearCookies();
  await signIn(page, declined);
  await sendTo(page, recipient.handle);

  const pending = await apiAs<PendingRequest[]>(
    recipientToken,
    'GET',
    '/api/v1/graph/friend-requests/incoming',
  );
  expect(pending.map(({ userId }) => userId).sort()).toEqual([acceptedId, declinedId].sort());

  await page.context().clearCookies();
  await signIn(page, recipient);
  await page.goto('/requests');
  const incoming = page.getByRole('region', { name: 'Friend requests', exact: true });
  const acceptedRow = incoming.getByRole('listitem').filter({ hasText: `@${accepted.handle}` });
  const declinedRow = incoming.getByRole('listitem').filter({ hasText: `@${declined.handle}` });

  await expect(acceptedRow.getByRole('button', { name: 'Accept', exact: true })).toBeVisible();
  await expect(declinedRow.getByRole('button', { name: 'Decline', exact: true })).toBeVisible();
  await acceptedRow.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(acceptedRow.getByRole('button', { name: 'Accept', exact: true })).toHaveCount(0);
  await declinedRow.getByRole('button', { name: 'Decline', exact: true }).click();
  await expect(declinedRow.getByRole('button', { name: 'Decline', exact: true })).toHaveCount(0);

  // The persisted tray is now empty and not just visually collapsed.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Nothing waiting' })).toBeVisible();
  await expect(incoming).toHaveCount(0);
  expect(
    await apiAs<PendingRequest[]>(recipientToken, 'GET', '/api/v1/graph/friend-requests/incoming'),
  ).toEqual([]);

  const recipientFriends = await apiAs<Friend[]>(
    recipientToken,
    'GET',
    `/api/v1/graph/friends/${recipientId}`,
  );
  expect(recipientFriends.map(({ userId }) => userId)).toEqual([acceptedId]);
  const reciprocalFriends = await apiAs<Friend[]>(
    acceptedToken,
    'GET',
    `/api/v1/graph/friends/${acceptedId}`,
  );
  expect(reciprocalFriends.map(({ userId }) => userId)).toEqual([recipientId]);

  // The declined sender sees no DECLINED record; the pending row simply leaves their own list.
  expect(
    await apiAs<PendingRequest[]>(declinedToken, 'GET', '/api/v1/graph/friend-requests/outgoing'),
  ).toEqual([]);
  expect(
    await apiAs<Friend[]>(declinedToken, 'GET', `/api/v1/graph/friends/${declinedId}`),
  ).toEqual([]);

  await page.goto(`/u/${accepted.handle}`);
  await expect(
    page.getByRole('main').getByRole('button', { name: 'Friends', exact: true }),
  ).toBeVisible();
  await page.goto(`/u/${declined.handle}`);
  await expect(
    page.getByRole('main').getByRole('button', { name: 'Add friend', exact: true }),
  ).toBeVisible();
});
