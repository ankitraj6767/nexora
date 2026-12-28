import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

test('ordinary stale Save preserves a separately filed bookmark, reload shows its actual state, and removal is confirmed', async ({
  page,
}) => {
  test.slow();
  const author = await createVerifiedAccount('e2ebookmarka');
  const reader = await createVerifiedAccount('e2ebookmarkb');
  const authorToken = await tokenFor(author);
  const token = await tokenFor(reader);
  const text = `A private saved-list probe ${Date.now()}`;
  const post = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
    body: text,
    audience: 'PUBLIC',
  });
  await signIn(page, reader);
  await page.goto(`/p/${post.id}`);
  const main = page.locator('main#main');
  const save = main.getByRole('button', { name: 'Save', exact: true });
  const saved = main.getByRole('button', { name: 'Saved', exact: true });
  await expect(save).toBeEnabled();
  await expect(save).toHaveAttribute('aria-pressed', 'false');
  const collection = 'Reading & learning';
  // Another client files this bookmark while the page still has the previous own projection.
  await apiAs(token, 'PUT', `/api/v1/posts/${post.id}/bookmark`, { collection });
  await save.click();
  await expect(saved).toHaveAttribute('aria-pressed', 'true');
  const listFor = (name: string) =>
    apiAs<{ items: { id: string }[] }>(
      token,
      'GET',
      `/api/v1/bookmarks?${new URLSearchParams({ collection: name })}`,
    );
  expect((await listFor(collection)).items.map((item) => item.id)).toContain(post.id);
  expect((await listFor('')).items.map((item) => item.id)).not.toContain(post.id);
  const other = await apiAs<{ viewerBookmarked: boolean }>(
    authorToken,
    'GET',
    `/api/v1/posts/${post.id}`,
  );
  expect(other.viewerBookmarked).toBe(false);

  // An obsolete list position must retire the old cursor, not broaden the verified named filter.
  const namedFirst = `/saved?${new URLSearchParams({ collection })}`;
  const obsolete = 'obsolete_fixture_cursor';
  await page.goto(`/saved?${new URLSearchParams({ collection, cursor: obsolete })}`);
  const invalid = main.getByRole('alert');
  await expect(
    invalid.getByText('This list position is no longer valid. Open the first page of this view.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(main.getByText(text, { exact: true })).toHaveCount(0);
  const first = invalid.getByRole('link', { name: 'Back to the first page', exact: true });
  await expect(first).toHaveAttribute('href', namedFirst);
  const review = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      new URL(response.url()).pathname === '/saved' &&
      response.status() === 200,
  );
  await first.click();
  await review;
  const position = new URL(page.url());
  expect(position.searchParams.get('collection')).toBe(collection);
  expect(position.searchParams.has('cursor')).toBe(false);
  await expect(main.getByText(text, { exact: true })).toBeVisible();
  expect((await listFor(collection)).items.map((item) => item.id)).toEqual([post.id]);
  expect((await listFor('')).items.map((item) => item.id)).not.toContain(post.id);
  await page.goto(`/p/${post.id}`);
  await page.reload();
  await expect(saved).toBeEnabled();
  await expect(saved).toHaveAttribute('aria-pressed', 'true');
  await saved.click();
  await expect(save).toHaveAttribute('aria-pressed', 'false');
  expect(
    (await apiAs<{ viewerBookmarked: boolean }>(token, 'GET', `/api/v1/posts/${post.id}`))
      .viewerBookmarked,
  ).toBe(false);
  expect((await listFor(collection)).items.map((item) => item.id)).not.toContain(post.id);
  await page.reload();
  await expect(save).toHaveAttribute('aria-pressed', 'false');

  // A second ordinary default save then a real saved-list DELETE whose committed response is lost.
  await save.click();
  await expect(saved).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/saved');
  const row = main.getByRole('listitem').filter({ hasText: text });
  const remove = row.getByRole('button', { name: 'Remove', exact: true });
  await expect(remove).toBeEnabled();
  let writes = 0;
  await page.route('**/saved', async (route) => {
    if (route.request().method() !== 'POST' || !route.request().postData()?.includes(post.id)) {
      await route.continue();
      return;
    }
    writes += 1;
    const result = await route.fetch({ maxRedirects: 0 });
    expect(result.status()).toBe(200);
    await route.abort('failed');
  });
  await remove.click();
  await expect(row.getByRole('alert')).toContainText(
    'We couldn’t confirm this change to your saved posts.',
  );
  await expect(row.getByText(text, { exact: true })).toBeVisible();
  await expect(remove).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Save to collection', exact: true })).toHaveCount(0);
  await expect(row.getByText('Removed from saved.', { exact: true })).toHaveCount(0);
  expect(
    (await apiAs<{ viewerBookmarked: boolean }>(token, 'GET', `/api/v1/posts/${post.id}`))
      .viewerBookmarked,
  ).toBe(false);
  expect(writes).toBe(1);
  const reviewLink = row.getByRole('link', { name: 'Review saved posts', exact: true });
  await expect(reviewLink).toHaveAttribute('href', '/saved');
  const reviewRead = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      new URL(response.url()).pathname === '/saved' &&
      response.status() === 200,
  );
  await reviewLink.click();
  await reviewRead;
  await expect(
    main.getByRole('heading', { name: 'No visible saved posts here', exact: true }),
  ).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(writes).toBe(1);
});
