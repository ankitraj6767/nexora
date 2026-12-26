import { expect, test } from '@playwright/test';
import {
  createVerifiedPageAuthor,
  usesDisposablePageAuthorFixture,
  tieSyntheticPagePostTimes,
} from './helpers/page-author';
import { apiAs } from './helpers/api';
import { createVerifiedAccount, signIn } from './helpers/account';
import { userIdFor } from './helpers/graph';

type Post = {
  id: string;
  createdAt: string;
  authorId?: string | null;
  authorPage?: { pageId: string };
  audience: string;
};
type Timeline = { items: Post[]; nextCursor: string | null; totalCount: null };

test('published page timeline traverses exact timestamp ties with native cursor, rejects a different viewer and preserves no hidden author', async ({
  page,
  browser,
}) => {
  test.slow();
  test.skip(
    !usesDisposablePageAuthorFixture(),
    'Requires isolated hosted synthetic page author fixture',
  );
  const { account, token } = await createVerifiedPageAuthor('e2epageedit');
  const authorId = await userIdFor(token);
  const brandPage = await apiAs<{ id: string }>(token, 'POST', '/api/v1/pages', {
    name: 'Synthetic signed page timeline',
    slug: `${account.handle}-timeline`,
    category: 'Education',
  });
  const published = await apiAs<{ id: string; state: string }>(
    token,
    'POST',
    `/api/v1/pages/${brandPage.id}/state`,
    { state: 'PUBLISHED' },
  );
  expect(published).toMatchObject({ id: brandPage.id, state: 'PUBLISHED' });
  const ids: string[] = [];
  for (let i = 0; i < 22; i++) {
    const post = await apiAs<Post>(token, 'POST', '/api/v1/posts', {
      body: `Synthetic signed page post ${i}`,
      audience: 'PUBLIC',
      authorPageId: brandPage.id,
    });
    expect(post.authorPage?.pageId).toBe(brandPage.id);
    expect(post.authorId ?? null).toBeNull();
    ids.push(post.id);
  }
  tieSyntheticPagePostTimes(authorId, brandPage.id, ids);
  const ordered = [...ids].sort().reverse();
  const getPage = (cursor?: string) =>
    apiAs<Timeline>(
      null,
      'GET',
      `/api/v1/posts/page/${brandPage.id}/page?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
  const latest = await getPage();
  expect(latest.items.map((p) => p.id)).toEqual(ordered.slice(0, 20));
  expect(new Set(latest.items.map((p) => p.createdAt)).size).toBe(1);
  expect(
    latest.items.every(
      (p) => p.authorPage?.pageId === brandPage.id && p.authorId == null && p.audience === 'PUBLIC',
    ),
  ).toBe(true);
  expect(latest.nextCursor).toBeTruthy();
  expect(latest.totalCount).toBeNull();
  await page.goto(`/pages/${brandPage.id}`);
  const main = page.locator('main#main'),
    section = main.locator('section[aria-labelledby="page-posts"]');
  const rows = section.locator('li[data-page-post-id]'),
    actualIds = () =>
      rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-page-post-id')));
  await expect.poll(actualIds).toEqual(ordered.slice(0, 20));
  const older = section.getByRole('link', { name: 'Show older posts', exact: true });
  const href = await older.getAttribute('href');
  expect(href).toMatch(new RegExp(`^/pages/${brandPage.id}\\?cursor=[A-Za-z0-9_-]+$`));
  const cursor = new URL(href ?? '', page.url()).searchParams.get('cursor');
  if (!cursor) throw new Error('Expected UI-issued signed cursor');
  const next = await getPage(cursor);
  expect(next.items.map((p) => p.id)).toEqual(ordered.slice(20));
  expect(next.nextCursor).toBeNull();
  expect(next.totalCount).toBeNull();
  const document = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      response.request().resourceType() === 'document' &&
      new URL(response.url()).searchParams.get('cursor') === cursor,
  );
  await older.click();
  expect((await document).status()).toBe(200);
  await expect.poll(actualIds).toEqual(ordered.slice(20));
  await expect(section.getByRole('link', { name: 'Show older posts', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(new URL(href ?? '', page.url()).href);
  const otherContext = await browser.newContext();
  try {
    const otherPage = await otherContext.newPage(),
      other = await createVerifiedAccount('pagecursorother');
    await signIn(otherPage, other);
    await otherPage.goto(`/pages/${brandPage.id}?cursor=${encodeURIComponent(cursor)}`);
    const otherSection = otherPage
      .locator('main#main')
      .locator('section[aria-labelledby="page-posts"]');
    await expect(
      otherSection
        .getByRole('alert')
        .getByText('This older page link is no longer valid. Open the latest posts.', {
          exact: true,
        }),
    ).toBeVisible();
    await expect(otherSection.locator('li[data-page-post-id]')).toHaveCount(0);
    await otherSection.getByRole('link', { name: 'Latest posts', exact: true }).click();
    await expect
      .poll(() =>
        otherSection
          .locator('li[data-page-post-id]')
          .evaluateAll((items) => items.map((item) => item.getAttribute('data-page-post-id'))),
      )
      .toEqual(ordered.slice(0, 20));
  } finally {
    await otherContext.close();
  }
  await section.getByRole('link', { name: 'Latest posts', exact: true }).click();
  await expect.poll(actualIds).toEqual(ordered.slice(0, 20));
});
