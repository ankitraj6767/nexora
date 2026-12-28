import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';
type Collection = { name?: string | null; count: number; isDefault: boolean };
for (const lost of [false, true]) {
  test(`own explicit collection merge ${lost ? 'committed response lost' : 'confirmed'} preserves both saved posts without replay`, async ({
    page,
    context,
  }) => {
    test.slow();
    const backend = new URL(API_URL);
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        backend.protocol !== 'http:' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
      'Uses only disposable loopback synthetic collections',
    );
    const author = await createVerifiedAccount('renamepostauthor'),
      reader = await createVerifiedAccount(lost ? 'renamelostreader' : 'renamereader');
    const authorToken = await tokenFor(author),
      token = await tokenFor(reader);
    const source = 'Fixture source ' + reader.handle,
      target = 'Fixture target ' + reader.handle,
      aText = 'Synthetic source ' + reader.handle,
      bText = 'Synthetic target ' + reader.handle;
    const a = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
        body: aText,
        audience: 'PUBLIC',
      }),
      b = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
        body: bText,
        audience: 'PUBLIC',
      });
    for (const [post, collection] of [
      [a, source],
      [b, target],
    ] as const)
      expect(
        await apiAs<{ postId: string; collection: string }>(
          token,
          'PUT',
          `/api/v1/posts/${post.id}/bookmark`,
          { collection },
        ),
      ).toMatchObject({ postId: post.id, collection });
    const collections = () => apiAs<Collection[]>(token, 'GET', '/api/v1/bookmarks/collections');
    const items = (collection: string) =>
      apiAs<{ items: { id: string; viewerBookmarked: boolean }[]; nextCursor: string | null }>(
        token,
        'GET',
        `/api/v1/bookmarks?${new URLSearchParams({ collection, limit: '20' })}`,
      );
    const before = await collections();
    expect(before).toEqual(
      expect.arrayContaining([
        { name: source, count: 1, isDefault: false },
        { name: target, count: 1, isDefault: false },
      ]),
    );
    expect(before).toHaveLength(2);
    const href = `/saved?${new URLSearchParams({ collection: source })}`;
    await signIn(page, reader);
    await page.goto(href);
    const main = page.locator('main#main');
    await expect(main.getByText(aText, { exact: true })).toBeVisible();
    await expect(main.getByText(bText, { exact: true })).toHaveCount(0);
    const open = main.getByRole('button', { name: 'Rename collection', exact: true });
    await expect(open).toBeEnabled();
    const dialog = page.getByRole('dialog', { name: 'Rename this collection', exact: true }),
      draft = dialog.getByRole('textbox', { name: 'New collection name', exact: true });
    const choose = async () => {
      await open.click();
      await draft.clear();
      await draft.pressSequentially(target);
      await expect(draft).toHaveValue(target);
      await dialog.getByRole('button', { name: 'Review rename', exact: true }).click();
      await expect(
        dialog.getByText(
          `The collection ${target} already exists. Rename ${source} and combine its bookmarks with ${target}?`,
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        dialog.getByText(
          'Collections with the same name combine their bookmarks, including if another session creates that name before this change takes effect.',
          { exact: true },
        ),
      ).toBeVisible();
    };
    await choose();
    await dialog.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(draft).toHaveValue(target);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await collections()).toEqual(before);
    await choose();
    let writes = 0;
    await page.route(
      (url) => url.pathname === '/saved' && url.searchParams.get('collection') === source,
      async (route) => {
        if (
          route.request().method() !== 'POST' ||
          !route.request().headers()['next-action'] ||
          !route.request().postData()?.includes(source) ||
          !route.request().postData()?.includes(target)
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
    await dialog.getByRole('button', { name: 'Rename and merge', exact: true }).click();
    const message = lost
      ? 'We couldn’t confirm this collection rename. Review your saved collections before trying another change.'
      : 'Collection renamed. Review your current collection.';
    const review = main.getByRole(lost ? 'alert' : 'status').filter({ hasText: message });
    await expect(review.getByText(message, { exact: true })).toBeVisible();
    await expect(review.getByText('Requested name: ' + target, { exact: true })).toBeVisible();
    await expect(main.getByText(aText, { exact: true })).toHaveCount(0);
    await expect(open).toHaveCount(0);
    expect(await collections()).toEqual([{ name: target, count: 2, isDefault: false }]);
    expect((await items(source)).items).toEqual([]);
    const saved = await items(target);
    expect(saved.items.map((row) => row.id).sort()).toEqual([a.id, b.id].sort());
    expect(saved.items.every((row) => row.viewerBookmarked)).toBe(true);
    expect(saved.nextCursor).toBeNull();
    expect(writes).toBe(1);
    if (lost) {
      const opened = context.waitForEvent('page');
      await review
        .getByRole('link', { name: 'Review all saved posts (opens in a new tab)', exact: true })
        .click();
      const current = await opened;
      try {
        await current.waitForURL('**/saved');
        const currentMain = current.locator('main#main');
        await expect(currentMain.getByText(aText, { exact: true })).toBeVisible();
        await expect(currentMain.getByText(bText, { exact: true })).toBeVisible();
        await expect(
          currentMain.locator(`a[href="/saved?collection=${encodeURIComponent(target)}"]`),
        ).toBeVisible();
        await expect(
          currentMain.locator(`a[href="/saved?collection=${encodeURIComponent(source)}"]`),
        ).toHaveCount(0);
      } finally {
        await current.close();
      }
      await expect(review.getByText(message, { exact: true })).toBeVisible();
    } else {
      const link = review.getByRole('link', { name: 'Review current collection', exact: true });
      await expect(link).toHaveAttribute(
        'href',
        `/saved?${new URLSearchParams({ collection: target })}`,
      );
      const actual = page.waitForResponse(
        (response) =>
          response.request().isNavigationRequest() &&
          new URL(response.url()).pathname === '/saved' &&
          response.status() === 200,
      );
      await link.click();
      await actual;
      expect(new URL(page.url()).searchParams.get('collection')).toBe(target);
      await expect(main.getByText(aText, { exact: true })).toBeVisible();
      await expect(main.getByText(bText, { exact: true })).toBeVisible();
    }
    expect(writes).toBe(1);
  });
}
