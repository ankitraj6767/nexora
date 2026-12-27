import { expect, test } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';
import { createVerifiedPageAuthor, usesDisposablePageAuthorFixture } from './helpers/page-author';
import type { Page, PageView } from '@/lib/types';
test('current managed and followed Page directories consume genuine signed native continuation and return to first list without broader reads', async ({
  page,
  browser,
}) => {
  test.skip(!usesDisposablePageAuthorFixture(), 'Requires isolated hosted authorized page fixture');
  test.slow();
  const { account: owner, token: ownerToken } = await createVerifiedPageAuthor('e2epageedit');
  const follower = await createVerifiedAccount('pagefollowprobe');
  const followerToken = await tokenFor(follower);
  const ownerId = await userIdFor(ownerToken);
  const brands: PageView[] = [];
  for (const label of ['alpha', 'beta']) {
    const draft = await apiAs<PageView>(ownerToken, 'POST', '/api/v1/pages', {
      name: 'Synthetic directory ' + owner.handle + ' ' + label,
      slug: owner.handle + '-directory-' + label,
      category: 'Education',
    });
    expect(draft).toMatchObject({ ownerUserId: ownerId, viewerRole: 'ADMIN', state: 'DRAFT' });
    const published = await apiAs<PageView>(ownerToken, 'POST', `/api/v1/pages/${draft.id}/state`, {
      state: 'PUBLISHED',
    });
    expect(published).toMatchObject({
      id: draft.id,
      ownerUserId: ownerId,
      state: 'PUBLISHED',
      viewerRole: 'ADMIN',
    });
    brands.push(published);
    const followed = await apiAs<PageView>(
      followerToken,
      'POST',
      `/api/v1/pages/${draft.id}/followers`,
    );
    expect(followed).toMatchObject({ id: draft.id, state: 'PUBLISHED', viewerFollows: true });
  }
  // The server binds the cursor to the owner and list (not page size), so a real limit-one first page
  // provides a genuine continuation for the ordinary browser page size without exceeding creation caps.
  const lists = [
    { token: ownerToken, path: '/pages/managed', native: '/api/v1/pages/mine' },
    { token: followerToken, path: '/pages/directory/following', native: '/api/v1/pages/following' },
  ] as const;
  const results = [];
  for (const list of lists) {
    const first = await apiAs<Page<PageView>>(list.token, 'GET', list.native + '?limit=1');
    expect(first.items).toHaveLength(1);
    expect(first.totalCount).toBeNull();
    expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const cursor = first.nextCursor;
    if (!cursor) throw Error('Missing native synthetic own Page continuation');
    const older = await apiAs<Page<PageView>>(
      list.token,
      'GET',
      list.native + '?limit=50&cursor=' + encodeURIComponent(cursor),
    );
    expect(older.items).toHaveLength(1);
    expect(older.nextCursor).toBeNull();
    expect(older.totalCount).toBeNull();
    expect([...first.items, ...older.items].map((row) => row.id).sort()).toEqual(
      brands.map((row) => row.id).sort(),
    );
    const before = first.items[0],
      remaining = older.items[0];
    if (!before || !remaining) throw Error('Missing current fixture Page rows');
    results.push({ path: list.path, cursor, before, remaining });
  }
  const managed = results[0],
    followed = results[1];
  if (!managed || !followed) throw Error('Missing current native directory positions');
  const verify = async (target: typeof page, list: typeof managed) => {
    const href = list.path + '?cursor=' + encodeURIComponent(list.cursor);
    await target.goto(href);
    expect(new URL(target.url()).searchParams.get('cursor')).toBe(list.cursor);
    const main = target.locator('main#main');
    await expect(main.locator(`a[href="/pages/${list.remaining.id}"]`)).toHaveCount(1);
    await expect(main.getByText(list.remaining.name, { exact: true })).toBeVisible();
    await expect(main.locator(`a[href="/pages/${list.before.id}"]`)).toHaveCount(0);
    const nav = main.getByRole('navigation', { name: 'Page directory navigation', exact: true });
    const first = nav.getByRole('link', { name: 'Back to the first page', exact: true });
    await expect(first).toHaveAttribute('href', list.path);
    await expect(nav.getByRole('link', { name: 'Show more pages', exact: true })).toHaveCount(0);
    const response = target.waitForResponse(
      (r) =>
        r.request().isNavigationRequest() &&
        new URL(r.url()).pathname === list.path &&
        r.status() === 200,
    );
    await first.click();
    await response;
    await expect(target).toHaveURL(new RegExp(list.path + '$'));
    await expect(main.locator(`a[href="/pages/${list.before.id}"]`)).toHaveCount(1);
    await expect(main.locator(`a[href="/pages/${list.remaining.id}"]`)).toHaveCount(1);
  };
  await signIn(page, owner);
  await verify(page, managed);
  const context = await browser.newContext();
  try {
    const foreign = await context.newPage();
    await signIn(foreign, follower);
    await verify(foreign, followed);
  } finally {
    await context.close();
  }
});
