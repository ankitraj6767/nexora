import { expect, test } from '@playwright/test';
import { call, createCreator, signIn } from './helpers/creator';

test('publishes as a current page and reviews the real signed public timeline without revealing the operator', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const creator = await createCreator('stpubpg');
  const outsider = await createCreator('stpubobs');
  const slug = 'pg-' + creator.handle.toLowerCase().replace(/[^a-z0-9]/g, '-');
  const name = 'Synthetic publishing page';
  const body = 'Synthetic published page timeline witness';
  const created = await call('/api/v1/pages', {
    method: 'POST',
    token: creator.accessToken,
    body: { slug, name, category: 'Creator', description: 'Synthetic page fixture' },
  });
  expect(created.status).toBe(201);
  expect(created.json).toMatchObject({ ownerUserId: creator.userId, slug, state: 'DRAFT' });
  const id = (created.json as { id: string }).id;
  const published = await call('/api/v1/pages/' + id + '/state', {
    method: 'POST',
    token: creator.accessToken,
    body: { state: 'PUBLISHED' },
  });
  expect(published.status).toBe(200);
  expect(published.json).toMatchObject({
    id,
    state: 'PUBLISHED',
    viewerRole: 'ADMIN',
    canPublish: true,
  });
  await signIn(page, creator);
  await page.goto('/content');
  await page.getByLabel('Publish as', { exact: true }).selectOption(id);
  await expect(page.getByText('Posts from a page are public.', { exact: true })).toBeVisible();
  await page.getByLabel('Write a post').fill(body);
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Posted.' })).toBeVisible();
  const timeline = await call('/api/v1/posts/page/' + id + '/page?limit=20', {
    token: creator.accessToken,
  });
  expect(timeline.status).toBe(200);
  const posts = (
    timeline.json as {
      items: {
        id: string;
        body: string;
        authorId?: string;
        authorHandle?: string;
        authorDisplayName?: string;
      }[];
    }
  ).items.filter((p) => p.body === body);
  expect(posts).toHaveLength(1);
  const post = posts[0];
  if (!post) throw new Error('Expected the exact page timeline receipt');
  expect(post).toMatchObject({
    authorPage: { pageId: id },
    body,
    state: 'PUBLISHED',
    audience: 'PUBLIC',
    pendingApproval: false,
  });
  expect(post.authorId ?? null).toBeNull();
  expect(post.authorHandle ?? null).toBeNull();
  expect(post.authorDisplayName ?? null).toBeNull();
  await page.goto('/pages/' + id);
  await page.getByRole('link', { name: 'Published posts', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Published page posts', exact: true }),
  ).toBeVisible();
  await expect(page.getByText(body, { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Post insights' })).toHaveAttribute(
    'href',
    '/content/' + post.id,
  );

  // The public page timeline itself is readable by an outsider, but its management view is not.
  const publicRead = await call('/api/v1/posts/page/' + id + '/page?limit=20', {
    token: outsider.accessToken,
  });
  expect(publicRead.status).toBe(200);
  expect((publicRead.json as { items: unknown[] }).items).toContainEqual(
    expect.objectContaining({ id: post.id, authorPage: expect.objectContaining({ pageId: id }) }),
  );
  const other = await browser.newPage({ baseURL: new URL(page.url()).origin });
  try {
    await signIn(other, outsider);
    await other.goto('/pages/' + id + '/posts');
    await expect(
      other.getByRole('heading', { name: 'Published page posts', exact: true }),
    ).toBeVisible();
    await expect(
      other.getByRole('heading', { name: 'Not available to this account', exact: true }),
    ).toBeVisible();
    await expect(other.getByText(body, { exact: true })).toHaveCount(0);
    await expect(other.getByRole('link', { name: 'Post insights' })).toHaveCount(0);
  } finally {
    await other.close();
  }
});
