import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type Relationship = { following: boolean; followedBy: boolean };
type Candidate = { candidateId: string };
type Block = { userId: string };

async function readStatus(token: string, path: string) {
  const response = await fetch(new URL(path, API_URL), {
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(6_000),
  });
  await response.body?.cancel();
  return response.status;
}

test('blocking hides both profiles and recommendations, and an unavailable block row can unblock', async ({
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

  const owner = await createVerifiedAccount('blockowner');
  const other = await createVerifiedAccount('blockother');
  const ownerToken = await tokenFor(owner);
  const otherToken = await tokenFor(other);
  const ownerId = await userIdFor(ownerToken);
  const otherId = await userIdFor(otherToken);
  const ownerBody = `Public owner fixture ${owner.handle}`;
  const otherBody = `Public other fixture ${other.handle}`;
  const privateMetadataProbe = `Public profile bio fixture ${other.handle}`;
  await apiAs(otherToken, 'PATCH', '/api/v1/users/me/profile', { bio: privateMetadataProbe });
  const ownerPost = await apiAs<{ id: string }>(ownerToken, 'POST', '/api/v1/posts', {
    body: ownerBody,
    audience: 'PUBLIC',
  });
  const otherPost = await apiAs<{ id: string }>(otherToken, 'POST', '/api/v1/posts', {
    body: otherBody,
    audience: 'PUBLIC',
  });
  // Preserve the test browser device ID between synthetic account changes, only removing sessions.
  const clearSession = () => page.context().clearCookies({ name: /^nx_[ar]t$/ });
  const main = page.getByRole('main');

  await signIn(page, other);
  await page.goto(`/p/${ownerPost.id}`);
  await expect(main.getByText(ownerBody, { exact: true })).toBeVisible();

  // Build the real FOLLOWS_YOU recommendation through the profile UI before blocking.
  await page.goto(`/u/${owner.handle}`);
  await main.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Following', exact: true })).toBeVisible();
  await expect
    .poll(
      async () =>
        (await apiAs<Relationship>(otherToken, 'GET', `/api/v1/graph/relationship/${ownerId}`))
          .following,
    )
    .toBe(true);

  await clearSession();
  await signIn(page, owner);
  await page.goto('/discover');
  const discover = main.getByRole('region', { name: 'People you may know' });
  const suggestion = discover.getByRole('listitem').filter({ hasText: other.handle });
  await expect(suggestion.getByText('Follows you', { exact: true })).toBeVisible();
  const before = await apiAs<Candidate[]>(
    ownerToken,
    'GET',
    '/api/v1/recommendations/people?limit=6',
  );
  expect(before.map(({ candidateId }) => candidateId)).toContain(otherId);

  await page.goto(`/p/${otherPost.id}`);
  await expect(main.getByText(otherBody, { exact: true })).toBeVisible();
  await page.goto(`/u/${other.handle}`);
  await main.getByLabel(`More actions for ${other.displayName}`, { exact: true }).click();
  await main.getByRole('button', { name: 'Block', exact: true }).click();
  await expect(page).toHaveURL(/\/feed$/);
  const ownBlocks = await apiAs<Block[]>(ownerToken, 'GET', '/api/v1/graph/blocks');
  expect(ownBlocks.map(({ userId }) => userId)).toEqual([otherId]);
  expect(await apiAs<Block[]>(otherToken, 'GET', '/api/v1/graph/blocks')).toEqual([]);

  // Both directions must be denied by the backend. The original public posts remain extant.
  for (const [token, handle, postId, userId] of [
    [ownerToken, other.handle, otherPost.id, otherId],
    [otherToken, owner.handle, ownerPost.id, ownerId],
  ] as const) {
    expect(await readStatus(token, `/api/v1/users/${handle}`)).toBe(404);
    expect(await readStatus(token, `/api/v1/posts/${postId}`)).toBe(404);
    expect(await apiAs(token, 'GET', `/api/v1/users/summaries?ids=${userId}`)).toEqual([]);
    for (const domain of ['people', 'creators']) {
      const picks = await apiAs<Candidate[]>(
        token,
        'GET',
        `/api/v1/recommendations/${domain}?limit=6`,
      );
      expect(picks.map(({ candidateId }) => candidateId)).not.toContain(userId);
    }
  }

  await page.goto('/discover');
  await expect(main.getByRole('heading', { name: 'Discover', level: 1 })).toBeVisible();
  await expect(main.locator(`a[href="/u/${other.handle}"]`)).toHaveCount(0);
  await page.goto(`/u/${other.handle}`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(await page.content()).not.toContain(privateMetadataProbe);
  await page.goto(`/p/${otherPost.id}`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(await page.content()).not.toContain(otherBody);

  await clearSession();
  await signIn(page, other);
  await page.goto(`/p/${ownerPost.id}`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(await page.content()).not.toContain(ownerBody);

  // Only the blocker has a relationship record they can undo. Its profile identity is withheld.
  await clearSession();
  await signIn(page, owner);
  await page.goto('/settings/blocked');
  await expect(main.getByRole('heading', { name: 'Blocked accounts' })).toBeVisible();
  const row = main.getByRole('listitem').filter({ hasText: 'Not available' });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole('link')).toHaveCount(0);
  const unblock = row.getByRole('button', { name: 'Unblock', exact: true });
  await expect(unblock).toBeVisible();
  await unblock.click();
  await expect(row.getByText(/Unblock\? They will be able to see/)).toBeVisible();
  // The two confirmation targets must fit the actual card and viewport with no horizontal
  // overflow or overlapping hit boxes. The normal pointer clicks below must remain usable.
  const confirmFits = () =>
    row.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const doc = element.ownerDocument.documentElement;
      const buttons = Array.from(element.querySelectorAll('button'))
        .filter((button) => button.getClientRects().length > 0)
        .map((button) => button.getBoundingClientRect());
      const inside = buttons.every(
        (button) =>
          button.left >= bounds.left - 1 &&
          button.right <= bounds.right + 1 &&
          button.top >= bounds.top - 1 &&
          button.bottom <= bounds.bottom + 1 &&
          button.left >= -1 &&
          button.right <= doc.clientWidth + 1,
      );
      const [first, second] = buttons;
      const disjoint =
        !!first &&
        !!second &&
        (first.right <= second.left + 1 ||
          second.right <= first.left + 1 ||
          first.bottom <= second.top + 1 ||
          second.bottom <= first.top + 1);
      return {
        count: buttons.length,
        inside,
        disjoint,
        noHorizontalOverflow: doc.scrollWidth <= doc.clientWidth + 1,
      };
    });
  await expect.poll(confirmFits).toEqual({
    count: 2,
    inside: true,
    disjoint: true,
    noHorizontalOverflow: true,
  });
  await row.getByRole('button', { name: 'Keep blocked', exact: true }).click();
  expect(
    (await apiAs<Block[]>(ownerToken, 'GET', '/api/v1/graph/blocks')).map(({ userId }) => userId),
  ).toEqual([otherId]);
  await unblock.click();
  await expect
    .poll(confirmFits)
    .toEqual({ count: 2, inside: true, disjoint: true, noHorizontalOverflow: true });
  await unblock.click();
  await expect.poll(() => apiAs<Block[]>(ownerToken, 'GET', '/api/v1/graph/blocks')).toEqual([]);
  await page.reload();
  await expect(main.getByRole('heading', { name: 'You have not blocked anyone' })).toBeVisible();

  // The follow edge was destroyed, not restored. Ordinary public reading works again.
  const after = await apiAs<Relationship>(
    ownerToken,
    'GET',
    `/api/v1/graph/relationship/${otherId}`,
  );
  expect(after).toMatchObject({ following: false, followedBy: false });
  expect(await readStatus(otherToken, `/api/v1/posts/${ownerPost.id}`)).toBe(200);
  expect(await readStatus(ownerToken, `/api/v1/posts/${otherPost.id}`)).toBe(200);
  await page.goto(`/p/${otherPost.id}`);
  await expect(main.getByText(otherBody, { exact: true })).toBeVisible();
});
