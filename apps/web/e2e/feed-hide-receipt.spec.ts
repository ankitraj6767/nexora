import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

for (const lost of [false, true]) {
  test(`feed hide ${lost ? 'committed response lost' : 'confirmed'} only affects current viewer feed, not the post`, async ({
    page,
  }) => {
    test.slow();
    const backend = new URL(API_URL);
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
        backend.protocol !== 'http:' ||
        !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
      'Disposable loopback synthetic feed only',
    );
    const author = await createVerifiedAccount('hideauthor'),
      viewer = await createVerifiedAccount(lost ? 'hidelostviewer' : 'hideviewer');
    const authorToken = await tokenFor(author),
      token = await tokenFor(viewer),
      authorId = await userIdFor(authorToken);
    await apiAs(token, 'POST', `/api/v1/graph/follows/${authorId}`);
    const text = 'Synthetic feed selected ' + viewer.handle,
      neighboring = 'Synthetic feed neighbor ' + viewer.handle;
    const selected = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
      body: text,
      audience: 'PUBLIC',
    });
    const neighbor = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
      body: neighboring,
      audience: 'PUBLIC',
    });
    const feed = () =>
      apiAs<{ items: { id: string }[] }>(token, 'GET', '/api/v1/feed/following?limit=20');
    await expect
      .poll(async () => (await feed()).items.map((row) => row.id), { timeout: 30_000 })
      .toEqual(expect.arrayContaining([selected.id, neighbor.id]));
    await signIn(page, viewer);
    await page.goto('/feed?tab=following');
    const main = page.locator('main#main'),
      card = main.getByRole('article').filter({ hasText: text });
    await expect(card).toHaveCount(1);
    await expect(card.getByText(text, { exact: true })).toBeVisible();
    await expect(main.getByText(neighboring, { exact: true })).toBeVisible();
    const hide = card.getByRole('button', { name: 'Hide from feed', exact: true });
    await expect(hide).toBeEnabled();
    let writes = 0;
    await page.route(
      (url) => url.pathname === '/feed' && url.searchParams.get('tab') === 'following',
      async (route) => {
        if (
          route.request().method() !== 'POST' ||
          !route.request().headers()['next-action'] ||
          !route.request().postData()?.includes(selected.id)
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
    await hide.click();
    if (lost) {
      await expect(
        card
          .getByRole('alert')
          .getByText(
            'We couldn’t confirm whether this post was hidden from your feed. Review your current feed before another attempt.',
            { exact: true },
          ),
      ).toBeVisible();
      await expect(hide).toBeDisabled();
      await expect(card.getByText(text, { exact: true })).toBeVisible();
    } else {
      const confirmed = main
        .getByRole('status')
        .filter({ hasText: 'Hidden from your feed. The post itself was not deleted.' });
      await expect(confirmed).toHaveCount(1);
      await expect(confirmed).toHaveText('Hidden from your feed. The post itself was not deleted.');
      await expect(confirmed).toBeVisible();
      await expect(main.getByText(text, { exact: true })).toHaveCount(0);
    }
    await expect(main.getByText(neighboring, { exact: true })).toBeVisible();
    const current = (await feed()).items.map((row) => row.id);
    expect(current).not.toContain(selected.id);
    expect(current).toContain(neighbor.id);
    // Current feed page changed; selected post still exists for both ordinary authorized actors.
    expect(await apiAs(token, 'GET', `/api/v1/posts/${selected.id}`)).toMatchObject({
      id: selected.id,
      body: text,
      isOwn: false,
    });
    expect(await apiAs(authorToken, 'GET', `/api/v1/posts/${selected.id}`)).toMatchObject({
      id: selected.id,
      body: text,
      isOwn: true,
    });
    expect(writes).toBe(1);
    if (lost) {
      const read = page.waitForResponse(
        (response) =>
          response.request().isNavigationRequest() &&
          response.request().method() === 'GET' &&
          new URL(response.url()).pathname === '/feed' &&
          response.status() === 200,
      );
      await card.getByRole('link', { name: 'Review current feed', exact: true }).click();
      await read;
      await expect(
        main
          .getByRole('navigation', { name: 'Feed', exact: true })
          .getByRole('link', { name: 'Following', exact: true }),
      ).toBeVisible();
    }
    await page.goto('/feed?tab=following');
    await expect(main.getByText(neighboring, { exact: true })).toBeVisible();
    await expect(main.getByText(text, { exact: true })).toHaveCount(0);
    expect(writes).toBe(1);
  });
}
