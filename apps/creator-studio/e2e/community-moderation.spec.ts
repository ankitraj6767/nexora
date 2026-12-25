import { expect, test } from '@playwright/test';
import { call, createAccount, createCreator, signIn } from './helpers/creator';

test('community moderator approves and denies exact requests, publishes and rejects exact held posts', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const owner = await createCreator('stcomm');
  const member = await createAccount('stjoin');
  const denied = await createAccount('stdeny');
  const slug = `c-${owner.handle.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
  const community = await call('/api/v1/communities', {
    method: 'POST',
    token: owner.accessToken,
    body: {
      slug,
      name: 'Synthetic moderation community',
      visibility: 'RESTRICTED',
      approvalRequired: true,
      postApprovalRequired: true,
    },
  });
  expect(community.status).toBe(201);
  const { id } = community.json as { id: string };
  const join = await call(`/api/v1/communities/${id}/join`, {
    method: 'POST',
    token: member.accessToken,
    body: { message: 'Synthetic applicant to approve' },
  });
  const refused = await call(`/api/v1/communities/${id}/join`, {
    method: 'POST',
    token: denied.accessToken,
    body: { message: 'Synthetic applicant to deny' },
  });
  expect(join.status).toBe(200);
  expect(join.json).toMatchObject({ state: 'REQUESTED' });
  expect(refused.status).toBe(200);
  expect(refused.json).toMatchObject({ state: 'REQUESTED' });
  await signIn(page, owner);
  await page.goto(`/communities/${id}`);
  const approve = page.getByRole('listitem').filter({ hasText: 'Synthetic applicant to approve' });
  await approve.getByRole('button', { name: 'Approve', exact: true }).click();
  await approve.getByRole('button', { name: 'Confirm approve' }).click();
  await expect(approve.getByRole('status')).toHaveText('Approved. They are now a member.');
  const membership = await call(`/api/v1/communities/${id}`, { token: member.accessToken });
  expect(membership.status).toBe(200);
  expect(membership.json).toMatchObject({ viewerRole: 'MEMBER' });
  const reject = page.getByRole('listitem').filter({ hasText: 'Synthetic applicant to deny' });
  await reject.getByRole('button', { name: 'Deny', exact: true }).click();
  await reject.getByLabel(/Note for other moderators/).fill('Synthetic private moderator note');
  await reject.getByRole('button', { name: 'Confirm deny' }).click();
  await expect(reject.getByRole('status')).toHaveText('Denied. The applicant is not notified.');
  const queue = await call(`/api/v1/communities/${id}/join-requests?limit=50`, {
    token: owner.accessToken,
  });
  expect(queue.status).toBe(200);
  expect((queue.json as { items: unknown[] }).items).toEqual([]);
  const deniedMembership = await call(`/api/v1/communities/${id}`, { token: denied.accessToken });
  expect(deniedMembership.status).toBe(200);
  expect((deniedMembership.json as { viewerRole?: string }).viewerRole ?? null).toBeNull();
  const outsiderQueue = await call(`/api/v1/communities/${id}/join-requests?limit=50`, {
    token: denied.accessToken,
  });
  expect([403, 404]).toContain(outsiderQueue.status);
  const one = await call('/api/v1/posts', {
    method: 'POST',
    token: member.accessToken,
    body: { communityId: id, audience: 'PUBLIC', body: 'Synthetic held post to publish' },
  });
  const two = await call('/api/v1/posts', {
    method: 'POST',
    token: member.accessToken,
    body: { communityId: id, audience: 'PUBLIC', body: 'Synthetic held post to reject' },
  });
  expect(one.status).toBe(201);
  expect(two.status).toBe(201);
  expect(one.json).toMatchObject({ pendingApproval: true });
  expect(two.json).toMatchObject({ pendingApproval: true });
  await reject.getByRole('button', { name: 'Refresh queue' }).click();
  const publish = page.getByRole('listitem').filter({ hasText: 'Synthetic held post to publish' });
  await publish.getByRole('button', { name: 'Publish', exact: true }).click();
  await publish.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(publish.getByRole('status')).toHaveText('Published to the community.');
  const postId = (one.json as { id: string }).id;
  const live = await call(`/api/v1/posts/${postId}`, { token: member.accessToken });
  expect(live.status).toBe(200);
  expect(live.json).toMatchObject({ communityId: id, pendingApproval: false });
  const rejectPost = page
    .getByRole('listitem')
    .filter({ hasText: 'Synthetic held post to reject' });
  await rejectPost.getByRole('button', { name: 'Reject', exact: true }).click();
  await rejectPost.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(rejectPost.getByRole('status')).toHaveText(
    'Rejected. The author is not notified; it leaves their pending list.',
  );
  expect(
    (await call(`/api/v1/posts/${(two.json as { id: string }).id}`, { token: member.accessToken }))
      .status,
  ).toBe(404);
  const pending = await call(`/api/v1/posts/community/${id}/pending?limit=50`, {
    token: owner.accessToken,
  });
  expect(pending.status).toBe(200);
  expect(pending.json).toEqual([]);
});
