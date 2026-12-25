import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type Relationship = { viewerFollowsTarget: boolean };
type FollowingFeed = { items: { id: string }[] };

test('Following shows a followers-only post after following and removes access on unfollow', async ({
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

  const viewer = await createVerifiedAccount('followingviewer');
  const author = await createVerifiedAccount('followingauthor');
  const stranger = await createVerifiedAccount('followingstranger');
  const viewerToken = await tokenFor(viewer);
  const authorToken = await tokenFor(author);
  const strangerToken = await tokenFor(stranger);
  const authorId = await userIdFor(authorToken);

  await signIn(page, viewer);
  const main = page.getByRole('main');
  await page.goto(`/u/${author.handle}`);
  await main.getByRole('button', { name: 'Follow', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Following', exact: true })).toBeVisible();
  const relationship = () =>
    apiAs<Relationship>(viewerToken, 'GET', `/api/v1/graph/relationship/${authorId}`);
  await expect.poll(async () => (await relationship()).viewerFollowsTarget).toBe(true);

  // Publish fixtures only after the real UI follow has committed; the feed must fan these rows out
  // using the same real backend and visibility evaluator as a normal post.
  const followedBody = `Followers only ${author.handle}`;
  const unrelatedBody = `Unrelated public post ${stranger.handle}`;
  const followed = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
    body: followedBody,
    audience: 'FOLLOWERS',
  });
  const unrelated = await apiAs<{ id: string }>(strangerToken, 'POST', '/api/v1/posts', {
    body: unrelatedBody,
    audience: 'PUBLIC',
  });
  const feed = () => apiAs<FollowingFeed>(viewerToken, 'GET', '/api/v1/feed/following?limit=20');
  await expect
    .poll(async () => (await feed()).items.map(({ id }) => id), { timeout: 30_000 })
    .toContain(followed.id);
  expect((await feed()).items.map(({ id }) => id)).not.toContain(unrelated.id);
  expect(await apiAs(viewerToken, 'GET', `/api/v1/posts/${followed.id}`)).toMatchObject({
    id: followed.id,
    body: followedBody,
  });

  const followingTab = main
    .getByRole('navigation', { name: 'Feed', exact: true })
    .getByRole('link', { name: 'Following', exact: true });
  await page.goto('/feed');
  await followingTab.click();
  await expect(page).toHaveURL(/\/feed\?tab=following$/);
  await expect(followingTab).toHaveAttribute('aria-current', 'page');
  await expect(main.getByText(followedBody, { exact: true })).toBeVisible();
  await expect(main.getByText(unrelatedBody, { exact: true })).toHaveCount(0);

  await page.goto(`/u/${author.handle}`);
  await main.getByRole('button', { name: 'Following', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Follow', exact: true })).toBeVisible();
  await expect.poll(async () => (await relationship()).viewerFollowsTarget).toBe(false);
  expect((await feed()).items.map(({ id }) => id)).not.toContain(followed.id);

  await page.goto('/feed');
  await followingTab.click();
  await expect(page).toHaveURL(/\/feed\?tab=following$/);
  await expect(followingTab).toHaveAttribute('aria-current', 'page');
  await expect(main.getByText(followedBody, { exact: true })).toHaveCount(0);
  await expect(main.getByText(unrelatedBody, { exact: true })).toHaveCount(0);

  const refused = await fetch(new URL(`/api/v1/posts/${followed.id}`, backend), {
    headers: {
      Authorization: `Bearer ${viewerToken}`,
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(6_000),
  });
  expect(refused.status).toBe(404);
  await refused.body?.cancel();
  await page.goto(`/p/${followed.id}`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(await page.content()).not.toContain(followedBody);
});
