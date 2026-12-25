import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';
test('recipient confirms permanent private invite decline and withdraws only their own pending join request', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses disposable local API accounts',
  );
  test.slow();
  const owner = await createVerifiedAccount('cmdeclineowner'),
    recipient = await createVerifiedAccount('cmdeclinerecipient');
  await befriend(owner, recipient);
  const ownerToken = await tokenFor(owner),
    recipientToken = await tokenFor(recipient),
    recipientId = await userIdFor(recipientToken);
  const name = 'Private invitation decision ' + Date.now();
  const privateCommunity = await apiAs<{ id: string }>(ownerToken, 'POST', '/api/v1/communities', {
    slug: 'decline-' + recipient.handle,
    name,
    visibility: 'PRIVATE',
    approvalRequired: false,
    postApprovalRequired: false,
  });
  const requested = await apiAs<{ id: string }>(ownerToken, 'POST', '/api/v1/communities', {
    slug: 'withdraw-' + recipient.handle,
    name: 'Pending join ' + Date.now(),
    visibility: 'PUBLIC',
    approvalRequired: true,
    postApprovalRequired: false,
  });
  const invite = await apiAs<{ inviteId: string }>(
    ownerToken,
    'POST',
    `/api/v1/communities/${privateCommunity.id}/invites`,
    { userId: recipientId },
  );
  const message = 'Own pending request ' + Date.now();
  const join = await apiAs<{ state: string; requestId: string }>(
    recipientToken,
    'POST',
    `/api/v1/communities/${requested.id}/join`,
    { message },
  );
  expect(join.state).toBe('REQUESTED');
  const pendingInvites = () =>
    apiAs<{ id: string }[]>(recipientToken, 'GET', '/api/v1/communities/invites?limit=50');
  const pendingRequests = () =>
    apiAs<{ id: string }[]>(
      recipientToken,
      'GET',
      '/api/v1/communities/join-requests/mine?limit=50',
    );
  await signIn(page, recipient);
  await page.goto('/communities/invites');
  const main = page.locator('main#main');
  const invitation = main
    .getByRole('listitem')
    .filter({ has: page.getByText(name, { exact: true }) });
  await expect(invitation).toBeVisible();
  await invitation.getByRole('button', { name: 'Decline', exact: true }).click();
  await expect(invitation.getByText(/Decline permanently/)).toBeVisible();
  expect((await pendingInvites()).some((row) => row.id === invite.inviteId)).toBe(true);
  await invitation.getByRole('button', { name: 'Yes, decline', exact: true }).click();
  await expect(main.getByText('No invitations waiting.', { exact: true })).toBeVisible();
  expect((await pendingInvites()).some((row) => row.id === invite.inviteId)).toBe(false);
  const denied = await fetch(`${API_URL}/api/v1/communities/${privateCommunity.id}`, {
    headers: {
      Authorization: `Bearer ${recipientToken}`,
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
    },
  });
  expect(denied.status).toBe(404);
  await denied.body?.cancel();

  const request = main.getByRole('listitem').filter({ hasText: message });
  await expect(request).toBeVisible();
  expect((await pendingRequests()).some((row) => row.id === join.requestId)).toBe(true);
  await request.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await expect(
    main.getByText('You are not waiting on any communities.', { exact: true }),
  ).toBeVisible();
  expect((await pendingRequests()).some((row) => row.id === join.requestId)).toBe(false);
  const current = await apiAs<{ viewerRole?: string; viewerRequestPending: boolean }>(
    recipientToken,
    'GET',
    `/api/v1/communities/${requested.id}`,
  );
  expect(current.viewerRequestPending).toBe(false);
  expect(current.viewerRole ?? null).toBeNull();
});
