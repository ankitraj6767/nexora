import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

test('approved-follower account creates a real pending own follow, permits cancellation, and grants content only after approval', async ({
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
  const owner = await createVerifiedAccount('followapprovalowner');
  const requester = await createVerifiedAccount('followapprovalreader');
  const ownerToken = await tokenFor(owner);
  const requesterToken = await tokenFor(requester);
  const ownerId = await userIdFor(ownerToken);
  const requesterId = await userIdFor(requesterToken);
  await apiAs(ownerToken, 'PATCH', '/api/v1/privacy/settings', {
    changes: { 'privacy.graph.follow_approval_required': true },
  });
  const body = `Followers-only fixture ${Date.now()}`;
  const post = await apiAs<{ id: string }>(ownerToken, 'POST', '/api/v1/posts', {
    body,
    audience: 'FOLLOWERS',
  });
  const pending = () =>
    apiAs<{ followId: string; userId: string }[]>(
      ownerToken,
      'GET',
      '/api/v1/graph/follow-requests',
    );
  const relationship = () =>
    apiAs<{ following: boolean; followPending: boolean }>(
      requesterToken,
      'GET',
      `/api/v1/graph/relationship/${ownerId}`,
    );
  async function privatePostStatus() {
    const response = await fetch(`${API_URL}/api/v1/posts/${post.id}`, {
      headers: {
        Authorization: `Bearer ${requesterToken}`,
        'X-Nexora-Platform': 'web',
        'X-Nexora-App-Version': '0.1.0',
      },
    });
    await response.body?.cancel();
    return response.status;
  }
  await signIn(page, requester);
  await page.goto(`/u/${owner.handle}`);
  const main = page.getByRole('main');
  const follow = main.getByRole('button', { name: 'Follow', exact: true });
  const requested = main.getByRole('button', { name: 'Requested', exact: true });
  await follow.click();
  await expect(requested).toBeVisible();
  await expect.poll(async () => (await pending()).map((r) => r.userId)).toContain(requesterId);
  expect(await relationship()).toMatchObject({ following: false, followPending: true });
  expect(await privatePostStatus()).toBe(404);
  // Pending approval must survive a fresh document, and only the viewer's own edge is cancellable.
  await page.reload();
  await expect(requested).toBeVisible();
  const inverse = await apiAs<{ following: boolean; followPending: boolean }>(
    ownerToken,
    'GET',
    `/api/v1/graph/relationship/${requesterId}`,
  );
  expect(inverse.followPending).toBe(false);
  await requested.click();
  await expect(follow).toBeVisible();
  await expect.poll(pending).toEqual([]);
  expect(await relationship()).toMatchObject({ following: false, followPending: false });
  await follow.click();
  await expect(requested).toBeVisible();
  await expect
    .poll(async () => (await pending()).find((r) => r.userId === requesterId)?.followId)
    .toBeTruthy();
  await page.context().clearCookies({ name: /^nx_[ar]t$/ });
  await signIn(page, owner);
  await page.goto('/requests');
  const row = main
    .getByRole('region', { name: 'Follow requests', exact: true })
    .getByRole('listitem')
    .filter({ hasText: requester.handle });
  await row.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect.poll(async () => (await relationship()).following).toBe(true);
  expect(await relationship()).toMatchObject({ following: true, followPending: false });
  expect(await privatePostStatus()).toBe(200);
  await page.context().clearCookies({ name: /^nx_[ar]t$/ });
  await signIn(page, requester);
  await page.goto(`/u/${owner.handle}`);
  await expect(main.getByRole('button', { name: 'Following', exact: true })).toBeVisible();
  await page.goto(`/p/${post.id}`);
  await expect(main.getByText(body, { exact: true })).toBeVisible();
});
