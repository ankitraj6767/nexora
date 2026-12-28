import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';

for (const lost of [false, true]) {
  test(`selected saved row ${lost ? 'committed unsave response lost' : 'confirmed unsave'} coordinates filing and exact filter review`, async ({
    page,
  }) => {
    test.slow();
    const backend = new URL(API_URL);
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        backend.protocol !== 'http:' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
      'Disposable loopback synthetic saved posts only',
    );
    const author = await createVerifiedAccount('unsaveauthor'),
      viewer = await createVerifiedAccount(lost ? 'unsavelostviewer' : 'unsaveviewer');
    const authorToken = await tokenFor(author),
      token = await tokenFor(viewer),
      collection = lost ? '' : 'Synthetic collection ' + viewer.handle;
    const text = 'Synthetic saved selected ' + viewer.handle,
      neighborText = 'Synthetic saved neighbor ' + viewer.handle;
    const post = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
      body: text,
      audience: 'PUBLIC',
    });
    const neighbor = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
      body: neighborText,
      audience: 'PUBLIC',
    });
    for (const id of [post.id, neighbor.id]) {
      expect(
        await apiAs<{ postId: string }>(token, 'PUT', `/api/v1/posts/${id}/bookmark`, {
          collection: collection || null,
        }),
      ).toMatchObject({ postId: id });
    }
    const params = new URLSearchParams({ collection });
    const href = '/saved?' + params.toString();
    const list = () =>
      apiAs<{ items: { id: string; viewerBookmarked: boolean }[]; nextCursor: string | null }>(
        token,
        'GET',
        '/api/v1/bookmarks?' + new URLSearchParams({ collection, limit: '20' }).toString(),
      );
    expect((await list()).items.map((r) => r.id).sort()).toEqual([post.id, neighbor.id].sort());
    await signIn(page, viewer);
    await page.goto(href);
    const main = page.locator('main#main'),
      row = main.getByRole('listitem').filter({ hasText: text }),
      neighborRow = main.getByRole('listitem').filter({ hasText: neighborText });
    await expect(row).toHaveCount(1);
    await expect(row.getByText(text, { exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Remove', exact: true })).toBeEnabled();
    await expect(
      row.getByRole('button', { name: 'Save to collection', exact: true }),
    ).toBeEnabled();
    await expect(neighborRow.getByText(neighborText, { exact: true })).toBeVisible();
    let writes = 0;
    await page.route(
      (url) => url.pathname === '/saved' && url.searchParams.get('collection') === collection,
      async (route) => {
        if (
          route.request().method() !== 'POST' ||
          !route.request().headers()['next-action'] ||
          !route.request().postData()?.includes(post.id)
        ) {
          await route.continue();
          return;
        }
        writes++;
        if (!lost) {
          await route.continue();
          return;
        }
        const response = await route.fetch({ maxRedirects: 0 });
        expect(response.status()).toBe(200);
        await route.abort('failed');
      },
    );
    // While choosing a filing destination the selected removal cannot begin.
    await row.getByRole('button', { name: 'Save to collection', exact: true }).click();
    const dialog = page.getByRole('dialog', {
      name: 'Save this post to a collection',
      exact: true,
    });
    await expect(dialog).toBeVisible();
    // The native modal marks the background inert. Verify the exact DOM control stays disabled.
    const inertRemove = row.locator('button').filter({ hasText: /^Remove$/ });
    await expect(inertRemove).toHaveCount(1);
    await expect(inertRemove).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(row.getByRole('button', { name: 'Remove', exact: true })).toBeEnabled();
    expect(writes).toBe(0);
    await row.getByRole('button', { name: 'Remove', exact: true }).click();
    const message = lost
      ? 'We couldn’t confirm this change to your saved posts. Review your saved list before trying again.'
      : 'Removed from saved.';
    const outcome = main.getByRole(lost ? 'alert' : 'status').filter({ hasText: message });
    await expect(outcome.getByText(message, { exact: true })).toBeVisible();
    const settledRow = main.getByRole('listitem').filter({ hasText: message });
    await expect(settledRow).toHaveCount(1);
    if (lost) await expect(settledRow.getByText(text, { exact: true })).toBeVisible();
    else await expect(main.getByText(text, { exact: true })).toHaveCount(0);
    await expect(settledRow.getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0);
    await expect(
      settledRow.getByRole('button', { name: 'Save to collection', exact: true }),
    ).toHaveCount(0);
    await expect(neighborRow.getByText(neighborText, { exact: true })).toBeVisible();
    await expect(neighborRow.getByRole('button', { name: 'Remove', exact: true })).toBeEnabled();
    await expect(
      neighborRow.getByRole('button', { name: 'Save to collection', exact: true }),
    ).toBeEnabled();
    const current = await list();
    expect(current.items.map((r) => ({ id: r.id, viewerBookmarked: r.viewerBookmarked }))).toEqual([
      { id: neighbor.id, viewerBookmarked: true },
    ]);
    expect(current.nextCursor).toBeNull();
    expect(await apiAs(token, 'GET', `/api/v1/posts/${post.id}`)).toMatchObject({
      id: post.id,
      viewerBookmarked: false,
    });
    expect(await apiAs(authorToken, 'GET', `/api/v1/posts/${post.id}`)).toMatchObject({
      id: post.id,
      body: text,
      isOwn: true,
    });
    expect(writes).toBe(1);
    const review = outcome.getByRole('link', { name: 'Review saved posts', exact: true });
    await expect(review).toHaveAttribute('href', href);
    const response = page.waitForResponse(
      (r) =>
        r.request().isNavigationRequest() &&
        r.request().method() === 'GET' &&
        new URL(r.url()).pathname === '/saved' &&
        new URL(r.url()).searchParams.get('collection') === collection &&
        r.status() === 200,
    );
    await review.click();
    await response;
    await expect(main.getByText(neighborText, { exact: true })).toBeVisible();
    await expect(main.getByText(text, { exact: true })).toHaveCount(0);
    expect(writes).toBe(1);
  });
}
