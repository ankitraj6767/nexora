import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';
function guard() {
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Disposable loopback synthetic hashtag only',
  );
}
type NativePage = {
  items: { id: string; body: string; entities: { kind: string; hashtag?: string }[] }[];
  nextCursor: string | null;
  totalCount: null;
};
test('same-owner opaque tag continuation keeps native rows and explicit first review for an unavailable position', async ({
  page,
}) => {
  test.slow();
  guard();
  const a = await createVerifiedAccount('tagpageauthor'),
    v = await createVerifiedAccount('tagpagereader');
  const token = await tokenFor(v),
    author = await tokenFor(a),
    tag = 'fixturetag' + Date.now().toString(36);
  const firstBody = 'Synthetic first #' + tag,
    secondBody = 'Synthetic second #' + tag;
  const first = await apiAs<{ id: string }>(author, 'POST', '/api/v1/posts', {
    body: firstBody,
    audience: 'PUBLIC',
  });
  const second = await apiAs<{ id: string }>(author, 'POST', '/api/v1/posts', {
    body: secondBody,
    audience: 'PUBLIC',
  });
  const read = (limit: number, cursor?: string) =>
    apiAs<NativePage>(
      token,
      'GET',
      `/api/v1/hashtags/${tag}/posts?${new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) })}`,
    );
  await expect
    .poll(async () => (await read(20)).items.map((row) => row.id))
    .toEqual(expect.arrayContaining([first.id, second.id]));
  const initial = await read(1);
  expect(initial.items).toHaveLength(1);
  expect(initial.nextCursor).toEqual(expect.any(String));
  expect(initial.totalCount).toBeNull();
  const old = initial.nextCursor;
  if (!old) throw Error('Native fixture did not return a continuation');
  const next = await read(20, old);
  expect(next.items).toHaveLength(1);
  expect(next.nextCursor).toBeNull();
  expect(new Set([initial.items[0]?.id, next.items[0]?.id])).toEqual(
    new Set([first.id, second.id]),
  );
  expect(next.items[0]?.entities).toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: 'HASHTAG', hashtag: tag })]),
  );
  await signIn(page, v);
  const url = '/tags/' + tag,
    main = page.locator('main#main');
  await page.goto(url + '?' + new URLSearchParams({ cursor: old }).toString());
  await expect(main.getByRole('heading', { name: '#' + tag, exact: true })).toBeVisible();
  const older = next.items[0]?.body ?? '';
  const newest = initial.items[0]?.body ?? '';
  expect(older).not.toBe('');
  expect(newest).not.toBe('');
  await expect(main.getByText(older, { exact: true })).toBeVisible();
  await expect(main.getByText(newest, { exact: true })).toHaveCount(0);
  await expect(
    main.getByText('No more visible posts were returned for #' + tag + '.', { exact: true }),
  ).toBeVisible();
  await expect(main.getByRole('link', { name: 'Back to newest', exact: true })).toHaveAttribute(
    'href',
    url,
  );
  await page.goto(url + '?cursor=bad%3D');
  await expect(
    main
      .getByRole('alert')
      .getByText(
        'This older-post link is no longer available. Review the newest posts for this tag.',
        { exact: true },
      ),
  ).toBeVisible();
  await expect(main.getByText(older, { exact: true })).toHaveCount(0);
  await expect(main.getByText(newest, { exact: true })).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Follow #' + tag, exact: true })).toHaveCount(0);
  const review = main.getByRole('link', { name: 'Back to newest', exact: true });
  const response = page.waitForResponse(
    (r) =>
      r.request().isNavigationRequest() &&
      r.request().method() === 'GET' &&
      new URL(r.url()).pathname === url &&
      !new URL(r.url()).search &&
      r.status() === 200,
  );
  await review.click();
  await response;
  await expect(main.getByText(firstBody, { exact: true })).toBeVisible();
  await expect(main.getByText(secondBody, { exact: true })).toBeVisible();
});
test('committed lost tag follow stays unconfirmed until fresh current tag review, never replays', async ({
  page,
}) => {
  test.slow();
  guard();
  const viewer = await createVerifiedAccount('taglostviewer'),
    token = await tokenFor(viewer),
    tag = 'tagfollow' + Date.now().toString(36);
  const body = 'Synthetic own #' + tag;
  const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
    body,
    audience: 'PUBLIC',
  });
  const summary = () =>
    apiAs<{ tag: string; following: boolean; postCount: number }>(
      token,
      'GET',
      `/api/v1/hashtags/${tag}`,
    );
  expect(await summary()).toMatchObject({ tag, following: false });
  await expect
    .poll(async () =>
      (await apiAs<NativePage>(token, 'GET', `/api/v1/hashtags/${tag}/posts?limit=20`)).items.map(
        (row) => row.id,
      ),
    )
    .toContain(post.id);
  await signIn(page, viewer);
  const url = '/tags/' + tag;
  await page.goto(url);
  const main = page.locator('main#main'),
    follow = main.getByRole('button', { name: 'Follow #' + tag, exact: true });
  await expect(main.getByText(body, { exact: true })).toBeVisible();
  await expect(follow).toBeEnabled();
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  let writes = 0;
  await page.route(
    (u) => u.pathname === url,
    async (route) => {
      if (
        route.request().method() !== 'POST' ||
        !route.request().headers()['next-action'] ||
        !route.request().postData()?.includes(tag)
      ) {
        await route.continue();
        return;
      }
      writes++;
      const res = await route.fetch({ maxRedirects: 0 });
      expect(res.status()).toBe(200);
      await route.abort('failed');
    },
  );
  await follow.click();
  await expect(
    main
      .getByRole('alert')
      .getByText('We couldn’t confirm your follow change. Review this tag before trying again.', {
        exact: true,
      }),
  ).toBeVisible();
  await expect(follow).toBeDisabled();
  await expect(follow).not.toHaveAttribute('aria-pressed');
  await expect(main.getByText(body, { exact: true })).toBeVisible();
  expect(await summary()).toMatchObject({ tag, following: true });
  expect(writes).toBe(1);
  const review = main.getByRole('link', { name: 'Review current tag', exact: true });
  await expect(review).toHaveAttribute('href', url);
  const response = page.waitForResponse(
    (r) =>
      r.request().isNavigationRequest() &&
      r.request().method() === 'GET' &&
      new URL(r.url()).pathname === url &&
      r.status() === 200,
  );
  await review.click();
  await response;
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  await expect(main.getByText(body, { exact: true })).toBeVisible();
  expect(await summary()).toMatchObject({ tag, following: true });
  expect(writes).toBe(1);
});
