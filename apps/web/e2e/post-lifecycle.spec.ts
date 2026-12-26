import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import { apiAs } from './helpers/api';
import type { PostView } from '@/lib/types';

async function readStatus(token: string, id: string) {
  return (
    await fetch(`${API_URL}/api/v1/posts/${id}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Nexora-Platform': 'web',
        'X-Nexora-App-Version': '0.1.0',
      },
    })
  ).status;
}

test('archive hides a real post from other viewers, restore makes it visible, and a committed lost delete stays locked for review', async ({
  page,
}) => {
  test.slow();
  const author = await createVerifiedAccount('e2elifeposta');
  const reader = await createVerifiedAccount('e2elifepostb');
  const token = await tokenFor(author);
  const readerToken = await tokenFor(reader);
  const text = `Synthetic post lifecycle ${Date.now()}`;
  const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
    body: text,
    audience: 'PUBLIC',
  });
  expect(await readStatus(readerToken, post.id)).toBe(200);
  await signIn(page, author);
  await page.goto(`/p/${post.id}`);
  const main = page.locator('main');
  await main.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled();
  const archived = await apiAs<PostView>(token, 'GET', `/api/v1/posts/${post.id}`);
  expect(archived.archivedAt).toBeTruthy();
  expect(await readStatus(readerToken, post.id)).toBe(404);
  await page.goto('/archive');
  const row = main.getByRole('listitem').filter({ hasText: text });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(main.getByRole('heading', { name: 'Nothing archived' })).toBeVisible();
  const restored = await apiAs<PostView>(token, 'GET', `/api/v1/posts/${post.id}`);
  expect(restored.archivedAt ?? null).toBeNull();
  expect(await readStatus(readerToken, post.id)).toBe(200);

  await page.goto(`/p/${post.id}`);
  const remove = main.getByRole('button', { name: 'Delete', exact: true });
  await remove.click();
  await expect(
    main.getByText('Delete this post? This cannot be undone.', { exact: true }),
  ).toBeVisible();
  let writes = 0;
  await page.route(`**/p/${post.id}`, async (route) => {
    if (route.request().method() !== 'POST' || !route.request().postData()?.includes(post.id)) {
      await route.continue();
      return;
    }
    writes += 1;
    const response = await route.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await route.abort('failed');
  });
  await remove.click();
  await expect(main.getByRole('alert')).toContainText('We couldn’t confirm this change.');
  await expect(remove).toBeDisabled();
  expect(new URL(page.url()).pathname).toBe(`/p/${post.id}`);
  expect(await readStatus(token, post.id)).toBe(404);
  expect(await readStatus(readerToken, post.id)).toBe(404);
  expect(writes).toBe(1);
  await main.getByRole('button', { name: 'Review post', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(writes).toBe(1);
});

test('a page author archives, restores and deletes their own page post without disclosing personal actor', async ({
  page,
}) => {
  test.slow();
  test.skip(
    !usesDisposablePageAuthorFixture(),
    'Requires the isolated hosted creator-role page author fixture',
  );
  const { account: author, token } = await createVerifiedPageAuthor('e2elifepage');
  const brand = await apiAs<{ id: string }>(token, 'POST', '/api/v1/pages', {
    name: 'Synthetic lifecycle page',
    slug: `${author.handle}-page`,
    category: 'Education',
  });
  await apiAs(token, 'POST', `/api/v1/pages/${brand.id}/state`, { state: 'PUBLISHED' });
  const text = `Synthetic page lifecycle ${Date.now()}`;
  const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
    body: text,
    audience: 'PUBLIC',
    authorPageId: brand.id,
  });
  await signIn(page, author);
  await page.goto(`/p/${post.id}`);
  const main = page.locator('main');
  await main.getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(main.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled();
  const archived = await apiAs<PostView>(token, 'GET', `/api/v1/posts/${post.id}`);
  expect(archived).toMatchObject({ isOwn: true, authorPage: { pageId: brand.id } });
  expect(archived.authorId ?? null).toBeNull();
  expect(archived.archivedAt).toBeTruthy();
  await page.goto('/archive');
  const row = main.getByRole('listitem').filter({ hasText: text });
  await row.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.goto(`/p/${post.id}`);
  const restored = await apiAs<PostView>(token, 'GET', `/api/v1/posts/${post.id}`);
  expect(restored.archivedAt ?? null).toBeNull();
  expect(restored.authorId ?? null).toBeNull();
  const remove = main.getByRole('button', { name: 'Delete', exact: true });
  await remove.click();
  await expect(
    main.getByText('Delete this post? This cannot be undone.', { exact: true }),
  ).toBeVisible();
  await remove.click();
  await page.waitForURL('**/feed');
  expect(await readStatus(token, post.id)).toBe(404);
});
