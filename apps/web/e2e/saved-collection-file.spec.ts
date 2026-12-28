import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';
for (const lost of [false, true]) {
  test(`explicit selected saved filing ${lost ? 'committed response lost to default' : 'confirmed to new name'} retains bookmark and never replays`, async ({
    page,
    context,
  }) => {
    test.slow();
    const backend = new URL(API_URL);
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        backend.protocol !== 'http:' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
      'Uses only disposable loopback synthetic saved filing',
    );
    const author = await createVerifiedAccount('filepostauthor'),
      reader = await createVerifiedAccount(lost ? 'filelostreader' : 'filereader');
    const authorToken = await tokenFor(author),
      token = await tokenFor(reader),
      text = 'Synthetic selected filing ' + reader.handle,
      name = 'Fixture collection ' + reader.handle;
    const post = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
      body: text,
      audience: 'PUBLIC',
    });
    const from = lost ? name : '',
      destination = lost ? '' : name;
    expect(
      await apiAs<{ postId: string; collection?: string }>(
        token,
        'PUT',
        `/api/v1/posts/${post.id}/bookmark`,
        { collection: from || null },
      ),
    ).toMatchObject({ postId: post.id });
    const list = (collection: string) =>
      apiAs<{ items: { id: string; viewerBookmarked: boolean }[]; nextCursor: string | null }>(
        token,
        'GET',
        `/api/v1/bookmarks?${new URLSearchParams({ collection, limit: '20' })}`,
      );
    expect((await list(from)).items.map((row) => row.id)).toEqual([post.id]);
    await signIn(page, reader);
    await page.goto(`/saved?${new URLSearchParams({ collection: from })}`);
    const main = page.locator('main#main'),
      row = main.getByRole('listitem').filter({ hasText: text });
    await expect(row).toHaveCount(1);
    await expect(row.getByText(text, { exact: true })).toBeVisible();
    const open = row.getByRole('button', { name: 'Save to collection', exact: true });
    await expect(open).toBeEnabled();
    const dialog = page.getByRole('dialog', {
      name: 'Save this post to a collection',
      exact: true,
    });
    const choose = async () => {
      await open.click();
      await dialog
        .getByLabel('Destination', { exact: true })
        .selectOption(lost ? 'default' : 'new');
      if (!lost) {
        const draft = dialog.getByRole('textbox', { name: 'New collection name', exact: true });
        await draft.pressSequentially(name);
        await expect(draft).toHaveValue(name);
      }
      await dialog.getByRole('button', { name: 'Review filing', exact: true }).click();
      await expect(
        dialog.getByText(
          lost
            ? 'Save this post to Unsorted, without a collection name?'
            : `Save this post to ${name}? If the name already exists, the post is filed there.`,
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        dialog.getByText(
          'If another session removes this bookmark before the change takes effect, this may save it again. It does not create a duplicate bookmark.',
          { exact: true },
        ),
      ).toBeVisible();
    };
    await choose();
    await dialog.getByRole('button', { name: 'Back', exact: true }).click();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect((await list(from)).items.map((row) => row.id)).toEqual([post.id]);
    await choose();
    let writes = 0;
    await page.route(
      (url) => url.pathname === '/saved' && url.searchParams.get('collection') === from,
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
    await dialog.getByRole('button', { name: 'Confirm filing', exact: true }).click();
    const message = lost
      ? 'We couldn’t confirm this post’s current collection. Review saved posts before another change.'
      : 'Post saved to the selected collection. Review the current collection.';
    const review = main.getByRole(lost ? 'alert' : 'status').filter({ hasText: message });
    await expect(review.getByText(message, { exact: true })).toBeVisible();
    await expect(
      review.getByText(`Requested collection: ${lost ? 'Unsorted' : name}`, { exact: true }),
    ).toBeVisible();
    await expect(main.getByText(text, { exact: true })).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Save to collection', exact: true })).toHaveCount(
      0,
    );
    expect((await list(from)).items).toEqual([]);
    const filed = await list(destination);
    expect(filed.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: post.id, viewerBookmarked: true })]),
    );
    expect(filed.items).toHaveLength(1);
    expect(filed.nextCursor).toBeNull();
    expect(
      await apiAs<{ id: string; viewerBookmarked: boolean }>(
        token,
        'GET',
        `/api/v1/posts/${post.id}`,
      ),
    ).toMatchObject({ id: post.id, viewerBookmarked: true });
    expect(writes).toBe(1);
    if (lost) {
      const opened = context.waitForEvent('page');
      await review
        .getByRole('link', { name: 'Review all saved posts (opens in a new tab)', exact: true })
        .click();
      const current = await opened;
      try {
        await current.waitForURL('**/saved');
        await expect(current.locator('main#main').getByText(text, { exact: true })).toBeVisible();
      } finally {
        await current.close();
      }
      await expect(review.getByText(message, { exact: true })).toBeVisible();
    } else {
      const link = review.getByRole('link', { name: 'Review current collection', exact: true });
      await expect(link).toHaveAttribute(
        'href',
        `/saved?${new URLSearchParams({ collection: name })}`,
      );
      const actual = page.waitForResponse(
        (response) =>
          response.request().isNavigationRequest() &&
          new URL(response.url()).pathname === '/saved' &&
          response.status() === 200,
      );
      await link.click();
      await actual;
      expect(new URL(page.url()).searchParams.get('collection')).toBe(name);
      await expect(main.getByText(text, { exact: true })).toBeVisible();
    }
    expect(writes).toBe(1);
  });
}
