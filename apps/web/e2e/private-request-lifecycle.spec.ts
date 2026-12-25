import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type Request = { requestId: string; userId: string };
type Friend = { userId: string };
type Relationship = {
  friends: boolean;
  friendRequestPending: boolean;
  outgoingFriendRequestId: string | null;
};

test('private profiles retain exact inbound and outbound request controls without disclosure', async ({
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

  const privateSender = await createVerifiedAccount('prvsender');
  const receiver = await createVerifiedAccount('prvreceiver');
  const withdrawTarget = await createVerifiedAccount('prvwithdraw');
  const senderToken = await tokenFor(privateSender);
  const receiverToken = await tokenFor(receiver);
  const targetToken = await tokenFor(withdrawTarget);
  const senderId = await userIdFor(senderToken);
  const receiverId = await userIdFor(receiverToken);
  const targetId = await userIdFor(targetToken);
  const privacy = (token: string) =>
    apiAs(token, 'PATCH', '/api/v1/privacy/settings', {
      changes: { 'privacy.profile.visibility': 'FRIENDS' },
    });
  const incoming = (token: string) =>
    apiAs<Request[]>(token, 'GET', '/api/v1/graph/friend-requests/incoming');
  const outgoing = (token: string) =>
    apiAs<Request[]>(token, 'GET', '/api/v1/graph/friend-requests/outgoing');
  const relationship = (token: string, target: string) =>
    apiAs<Relationship>(token, 'GET', `/api/v1/graph/relationship/${target}`);
  const main = page.getByRole('main');

  // The sender chooses friends-only profile visibility, then uses the real profile request action.
  await privacy(senderToken);
  await signIn(page, privateSender);
  await page.goto(`/u/${receiver.handle}`);
  await main.getByRole('button', { name: 'Add friend', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Requested', exact: true })).toBeVisible();
  const received = await incoming(receiverToken);
  expect(received.map(({ userId }) => userId)).toEqual([senderId]);
  expect(await relationship(senderToken, receiverId)).toMatchObject({
    friends: false,
    friendRequestPending: true,
    outgoingFriendRequestId: received[0]!.requestId,
  });
  await page.reload();
  await expect(main.getByRole('button', { name: 'Requested', exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Add friend', exact: true })).toHaveCount(0);
  expect(await apiAs(receiverToken, 'GET', `/api/v1/users/summaries?ids=${senderId}`)).toEqual([]);

  // A pending request carries its own authorization. A hidden profile must not mean "can't accept",
  // and must never be exposed as a work-around for the missing profile summary.
  await page.context().clearCookies({ name: /^nx_[ar]t$/ });
  await signIn(page, receiver);
  await page.goto(`/u/${privateSender.handle}`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await page.goto('/requests');
  const pending = main
    .getByRole('region', { name: 'Friend requests', exact: true })
    .getByRole('listitem')
    .filter({ hasText: 'Not available' });
  await expect(pending).toHaveCount(1);
  await expect(pending.getByRole('link')).toHaveCount(0);
  await expect(pending.getByRole('button', { name: 'Decline', exact: true })).toBeVisible();
  await pending.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect.poll(() => incoming(receiverToken)).toEqual([]);
  expect(
    (await apiAs<Friend[]>(receiverToken, 'GET', `/api/v1/graph/friends/${receiverId}`)).map(
      ({ userId }) => userId,
    ),
  ).toContain(senderId);
  await page.goto(`/u/${privateSender.handle}`);
  await expect(main.getByRole('button', { name: 'Friends', exact: true })).toBeVisible();
  expect(await relationship(receiverToken, senderId)).toMatchObject({
    friends: true,
    friendRequestPending: false,
    outgoingFriendRequestId: null,
  });

  // For outbound requests, a formerly visible recipient may hide their profile before the sender
  // withdraws. The sender owns the opaque pending request and the backend authorizes its withdrawal.
  await page.goto(`/u/${withdrawTarget.handle}`);
  await main.getByRole('button', { name: 'Add friend', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Requested', exact: true })).toBeVisible();
  const original = await outgoing(receiverToken);
  expect(original.map(({ userId }) => userId)).toEqual([targetId]);
  expect(await relationship(receiverToken, targetId)).toMatchObject({
    friends: false,
    friendRequestPending: true,
    outgoingFriendRequestId: original[0]!.requestId,
  });
  // The target sees no outgoing pending state merely because an incoming request exists.
  expect(await relationship(targetToken, receiverId)).toMatchObject({
    friends: false,
    friendRequestPending: false,
    outgoingFriendRequestId: null,
  });
  await page.reload();
  await expect(main.getByRole('button', { name: 'Requested', exact: true })).toBeVisible();
  await main.getByRole('button', { name: 'Requested', exact: true }).click();
  await expect.poll(() => outgoing(receiverToken)).toEqual([]);
  expect(await relationship(receiverToken, targetId)).toMatchObject({
    friends: false,
    friendRequestPending: false,
    outgoingFriendRequestId: null,
  });
  await page.reload();
  await expect(main.getByRole('button', { name: 'Add friend', exact: true })).toBeVisible();
  await main.getByRole('button', { name: 'Add friend', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Requested', exact: true })).toBeVisible();
  const sent = await outgoing(receiverToken);
  expect(sent.map(({ userId }) => userId)).toEqual([targetId]);
  expect(sent[0]!.requestId).not.toBe(original[0]!.requestId);
  expect(await relationship(receiverToken, targetId)).toMatchObject({
    friends: false,
    friendRequestPending: true,
    outgoingFriendRequestId: sent[0]!.requestId,
  });
  const targetPending = await incoming(targetToken);
  expect(targetPending.map(({ requestId }) => requestId)).toEqual(
    sent.map(({ requestId }) => requestId),
  );
  await privacy(targetToken);
  expect(await apiAs(receiverToken, 'GET', `/api/v1/users/summaries?ids=${targetId}`)).toEqual([]);
  await page.goto('/requests');
  const unavailable = main
    .getByRole('region', { name: 'Sent', exact: true })
    .getByRole('listitem')
    .filter({ hasText: 'Not available' });
  await expect(unavailable).toHaveCount(1);
  await expect(unavailable.getByRole('link')).toHaveCount(0);
  await unavailable.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await expect.poll(() => outgoing(receiverToken)).toEqual([]);
  expect(await incoming(targetToken)).toEqual([]);
  await page.reload();
  await expect(main.getByRole('heading', { name: 'Nothing waiting' })).toBeVisible();
});
