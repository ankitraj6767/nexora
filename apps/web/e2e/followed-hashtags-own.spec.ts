import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';
const routePath = '/settings/followed-hashtags';
type TagRow = { tag: string; followedAt: string };
type NativePage = { items: TagRow[]; nextCursor: string | null; totalCount: null };
function guard() {
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Disposable loopback synthetic own follows only',
  );
}
const ownPage = (token: string, limit = 20, cursor?: string) =>
  apiAs<NativePage>(
    token,
    'GET',
    `/api/v1/users/me/hashtags?${new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) })}`,
  );
async function follow(token: string, tag: string) {
  expect(await apiAs(token, 'PUT', `/api/v1/hashtags/${tag}/follow`)).toEqual({
    tag,
    following: true,
  });
}
test('own followed directory is discoverable and opens only a currently confirmed selected tag from its native older page', async ({
  page,
}) => {
  test.slow();
  guard();
  const account = await createVerifiedAccount('owntagdirectory'),
    token = await tokenFor(account),
    first = 'tagfirst' + Date.now().toString(36),
    second = 'tagsecond' + Date.now().toString(36);
  await follow(token, first);
  await follow(token, second);
  const initial = await ownPage(token, 1);
  expect(initial.items).toHaveLength(1);
  expect(initial.totalCount).toBeNull();
  expect(initial.nextCursor).toEqual(expect.any(String));
  const cursor = initial.nextCursor;
  if (!cursor) throw Error('Native own fixture has no continuation');
  const continuation = await ownPage(token, 20, cursor);
  expect(continuation.items).toHaveLength(1);
  expect(continuation.nextCursor).toBeNull();
  const newest = initial.items[0]?.tag ?? '',
    older = continuation.items[0]?.tag ?? '';
  expect(new Set([newest, older])).toEqual(new Set([first, second]));
  await signIn(page, account);
  await page.goto('/settings');
  const main = page.locator('main#main');
  const link = main.getByRole('link', { name: /^Followed hashtags/ });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', routePath);
  await link.click();
  await expect(main.getByRole('heading', { name: 'Followed hashtags', exact: true })).toBeVisible();
  await expect(main.getByText('#' + first, { exact: true })).toBeVisible();
  await expect(main.getByText('#' + second, { exact: true })).toBeVisible();
  const url = routePath + '?' + new URLSearchParams({ cursor }).toString();
  await page.goto(url);
  await expect(main.getByText('#' + older, { exact: true })).toBeVisible();
  await expect(main.getByText('#' + newest, { exact: true })).toHaveCount(0);
  await expect(
    main.getByRole('link', { name: 'Review newest followed tags', exact: true }),
  ).toHaveAttribute('href', routePath);
  const selected = main.getByRole('listitem').filter({ hasText: '#' + older });
  await expect(selected).toHaveCount(1);
  await expect(selected.locator('a[href^="/tags/"]')).toHaveCount(0);
  const open = selected.getByRole('button', { name: 'Open #' + older, exact: true });
  await expect(open).toBeEnabled();
  const tagUrl = '/tags/' + older;
  const response = page.waitForResponse(
    (r) =>
      r.request().isNavigationRequest() &&
      r.request().method() === 'GET' &&
      new URL(r.url()).pathname === tagUrl &&
      r.status() === 200,
  );
  await open.click();
  await response;
  await expect(main.getByRole('heading', { name: '#' + older, exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Follow #' + older, exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const back = main.getByRole('link', { name: 'Followed hashtags', exact: true });
  await expect(back).toHaveAttribute('href', routePath);
  await back.click();
  await expect(main.getByRole('heading', { name: 'Followed hashtags', exact: true })).toBeVisible();
  await expect(main.getByText('#' + first, { exact: true })).toBeVisible();
  await expect(main.getByText('#' + second, { exact: true })).toBeVisible();
});
for (const lost of [false, true]) {
  test(`own selected tag unfollow ${lost ? 'committed lost response' : 'confirmed'} preserves neighboring row and never replays`, async ({
    page,
  }) => {
    test.slow();
    guard();
    const account = await createVerifiedAccount(lost ? 'ownlosttag' : 'ownremovetag'),
      token = await tokenFor(account),
      tag = 'tagremove' + Date.now().toString(36),
      neighbor = 'tagneighbor' + Date.now().toString(36);
    await follow(token, tag);
    await follow(token, neighbor);
    const baseline = await ownPage(token);
    expect(new Set(baseline.items.map((row) => row.tag))).toEqual(new Set([tag, neighbor]));
    await signIn(page, account);
    await page.goto(routePath);
    const main = page.locator('main#main'),
      row = main.getByRole('listitem').filter({ hasText: '#' + tag }),
      other = main.getByRole('listitem').filter({ hasText: '#' + neighbor });
    await expect(row).toHaveCount(1);
    const remove = row.getByRole('button', { name: 'Unfollow #' + tag, exact: true });
    await expect(remove).toBeEnabled();
    await expect(
      other.getByRole('button', { name: 'Unfollow #' + neighbor, exact: true }),
    ).toBeEnabled();
    let writes = 0;
    await page.route(
      (url) => url.pathname === routePath,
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
        if (!lost) {
          await route.continue();
          return;
        }
        const response = await route.fetch({ maxRedirects: 0 });
        expect(response.status()).toBe(200);
        await route.abort('failed');
      },
    );
    await remove.click();
    const message = lost
      ? 'We couldn’t confirm this unfollow. Review your current followed tags before another attempt.'
      : 'Unfollowed #' + tag + '.';
    const outcome = row.getByRole(lost ? 'alert' : 'status');
    await expect(outcome.getByText(message, { exact: true })).toBeVisible();
    if (lost) await expect(row.getByText('#' + tag, { exact: true })).toBeVisible();
    else await expect(row.getByText('#' + tag, { exact: true })).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Unfollow #' + tag, exact: true })).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Open #' + tag, exact: true })).toHaveCount(0);
    await expect(
      other.getByRole('button', { name: 'Unfollow #' + neighbor, exact: true }),
    ).toBeEnabled();
    const current = await ownPage(token);
    expect(current.items).toEqual(baseline.items.filter((item) => item.tag === neighbor));
    expect(current.nextCursor).toBeNull();
    expect(await apiAs(token, 'GET', `/api/v1/hashtags/${tag}`)).toMatchObject({
      tag,
      following: false,
    });
    expect(await apiAs(token, 'GET', `/api/v1/hashtags/${neighbor}`)).toMatchObject({
      tag: neighbor,
      following: true,
    });
    expect(writes).toBe(1);
    const review = outcome.getByRole('link', { name: 'Review newest followed tags', exact: true });
    await expect(review).toHaveAttribute('href', routePath);
    const response = page.waitForResponse(
      (r) =>
        r.request().isNavigationRequest() &&
        r.request().method() === 'GET' &&
        new URL(r.url()).pathname === routePath &&
        r.status() === 200,
    );
    await review.click();
    await response;
    await expect(main.getByText('#' + neighbor, { exact: true })).toBeVisible();
    await expect(main.getByText('#' + tag, { exact: true })).toHaveCount(0);
    expect(writes).toBe(1);
  });
}
