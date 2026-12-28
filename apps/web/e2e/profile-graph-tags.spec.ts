import { test, expect } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { befriend, tokenFor, userIdFor } from './helpers/graph';
import { apiAs, eventually } from './helpers/api';
import { observeProfileSaveRender } from './helpers/profile-save-render';

/**
 * Display name editing, graph-list paging, hashtag pages, post insights and the composer's schedule option.
 *
 * Each is set up over the API and checked in the browser, so a failure points at the surface under test rather
 * than at the UI that would otherwise have been driven to get there.
 */
test.describe('profile, graph lists, tags and insights', () => {
  test('the display name can be changed, and a blank one is refused beside the field', async ({
    page,
  }, testInfo) => {
    const account = await createVerifiedAccount('e2ename');
    await signIn(page, account);
    await page.goto('/settings/profile');

    const main = page.locator('main#main');
    const name = main.getByLabel('Display name', { exact: true });
    await expect(name).toBeEnabled();
    // Whitespace passes `required` in the browser and is stripped to nothing by the server: BLANK.
    await name.fill('   ');
    await main.getByRole('button', { name: 'Save changes' }).click();
    await expect(main.getByText('Enter a name to show on your profile.')).toBeVisible();
    await expect(name).toHaveAttribute('aria-invalid', 'true');

    const renamed = `Renamed ${account.handle.slice(-6)}`;
    const render = await observeProfileSaveRender(page);
    let failed = true;
    try {
      await name.fill(renamed);
      await main.getByRole('button', { name: 'Save changes' }).click();
      await expect(main.getByText('Saved.', { exact: true })).toBeVisible();
      failed = false;
    } finally {
      await render.finish(failed, testInfo);
    }
    // The ordinary link reads a new document, not a cached or revalidated Flight view.
    const viewProfile = main.getByRole('link', { name: 'View profile', exact: true });
    await expect(viewProfile).toHaveAttribute('href', `/u/${account.handle}`);
    const fresh = page.waitForRequest(
      (request) =>
        request.isNavigationRequest() &&
        request.method() === 'GET' &&
        new URL(request.url()).pathname === `/u/${account.handle}`,
    );
    await viewProfile.click();
    await fresh;
    await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible();
  });

  test('hydrated own profile link editor saves exact ordered links and preserves durable readback', async ({
    page,
  }) => {
    const account = await createVerifiedAccount('e2elinks');
    const token = await tokenFor(account);
    type Profile = { links?: { url: string; label?: string }[] };
    await signIn(page, account);
    await page.goto('/settings/profile');
    const main = page.locator('main#main');
    const add = main.getByRole('button', { name: 'Add a link', exact: true });
    await expect(add).toBeEnabled();
    await add.click();
    const addresses = main.getByLabel('Address', { exact: true });
    const labels = main.getByLabel('Label (optional)', { exact: true });
    await expect(addresses).toHaveCount(1);
    await addresses.nth(0).fill('https://example.invalid/one');
    await labels.nth(0).fill('First link');
    await add.click();
    await expect(addresses).toHaveCount(2);
    await addresses.nth(1).fill('https://example.invalid/two');
    await labels.nth(1).fill('Second link');
    await main.getByRole('button', { name: 'Move link 2 up', exact: true }).click();
    await expect(addresses.nth(0)).toHaveValue('https://example.invalid/two');
    await expect(addresses.nth(1)).toHaveValue('https://example.invalid/one');
    await main.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(main.getByText('Saved.', { exact: true })).toBeVisible();
    const stored = await apiAs<Profile>(token, 'GET', '/api/v1/users/me');
    expect(stored.links).toEqual([
      { url: 'https://example.invalid/two', label: 'Second link' },
      { url: 'https://example.invalid/one', label: 'First link' },
    ]);
    await page.reload();
    await expect(addresses.nth(0)).toBeEnabled();
    await expect(addresses.nth(0)).toHaveValue('https://example.invalid/two');
    await expect(addresses.nth(1)).toHaveValue('https://example.invalid/one');
    await expect(labels.nth(0)).toHaveValue('Second link');
    await expect(labels.nth(1)).toHaveValue('First link');
  });

  test('a short followers list offers no Load more', async ({ page }) => {
    const owner = await createVerifiedAccount('e2eglo');
    const follower = await createVerifiedAccount('e2eglf');
    const ownerId = await userIdFor(await tokenFor(owner));
    await apiAs(await tokenFor(follower), 'POST', `/api/v1/graph/follows/${ownerId}`);

    await signIn(page, owner);
    await page.goto(`/u/${owner.handle}/followers`);
    const followers = page.getByRole('main');
    const followerRow = followers.getByRole('listitem').filter({ hasText: `@${follower.handle}` });
    const followerLink = followerRow
      .getByRole('link')
      .and(followerRow.locator(`a[href="/u/${follower.handle}"]`));
    await expect(followerLink).toBeVisible();
    await expect(followerLink.getByText(follower.displayName, { exact: true })).toBeVisible();
    // One row and nothing after it: the probe past the last row found nothing, so there is no button.
    await expect(followers.getByRole('button', { name: 'Load more' })).toHaveCount(0);
    await expect(followers.getByText(/Showing the first/)).toHaveCount(0);
  });

  test('close friends rejects a repeated search term without losing the private list', async ({
    page,
  }) => {
    const account = await createVerifiedAccount('e2eclose');
    await signIn(page, account);

    const response = await page.goto('/settings/close-friends?q=first&q=second');
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: 'Close friends' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'No close friends yet' })).toBeVisible();
    await expect(
      page
        .getByRole('main')
        .getByText('Search is not available right now. Try again.', { exact: true }),
    ).toBeVisible();

    const search = page.getByRole('search');
    const query = search.getByRole('searchbox', { name: 'Search people to add' });
    await expect(query).toHaveValue('');
    await query.fill('monsoon');
    await search.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/close-friends\?q=monsoon$/);
    await expect(query).toHaveValue('monsoon');
    await expect(page.getByRole('heading', { level: 1, name: 'Close friends' })).toBeVisible();
  });

  test('close friends does not repeat an add after confirmation is lost', async ({ page }) => {
    test.slow();
    const isLoopback = (value: string) =>
      ['localhost', '127.0.0.1', '[::1]'].includes(new URL(value).hostname);
    test.skip(
      Boolean(process.env.PLAYWRIGHT_BASE_URL) || !isLoopback(API_URL),
      'Local synthetic API only',
    );

    const owner = await createVerifiedAccount('cfowner');
    const friend = await createVerifiedAccount('cffriend');
    await befriend(owner, friend);
    const friendId = await userIdFor(await tokenFor(friend));
    const ownerToken = await tokenFor(owner);
    const encodedHandle = encodeURIComponent(friend.handle);
    await eventually(async () => {
      const results = await apiAs<{ results: { id: string }[] }>(
        ownerToken,
        'GET',
        `/api/v1/search/users?q=${encodedHandle}&limit=15`,
      );
      return results.results.some((row) => row.id === friendId);
    });
    await signIn(page, owner);
    await page.goto(`/settings/close-friends?q=${encodedHandle}`);

    let calls = 0;
    let actionStatus = 0;
    await page.route(
      (url) => url.pathname === '/settings/close-friends',
      async (route) => {
        const request = route.request();
        if (request.method() !== 'POST' || !request.headers()['next-action']) {
          await route.continue();
          return;
        }
        calls += 1;
        if (calls === 1) {
          const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
          actionStatus = response.status();
          await response.dispose();
        }
        await route.abort('failed');
      },
    );
    const add = page.getByRole('button', { name: /^Add: / });
    await expect(add).toHaveCount(1);
    await add.click();
    await expect(page.getByText(/We couldn’t confirm the change/)).toBeVisible();
    expect(actionStatus).toBe(200);
    await expect(add).toHaveCount(0);

    const entries = await apiAs<{ userId: string }[]>(
      ownerToken,
      'GET',
      '/api/v1/graph/close-friends',
    );
    expect(entries.filter((row) => row.userId === friendId)).toHaveLength(1);
    const checkList = page.getByRole('link', { name: 'Check Close friends list' });
    // Require a real pointer target on narrow screens; do not force a click through overlapping UI.
    await checkList.click({ trial: true, timeout: 10_000 });
    await checkList.click();
    await expect(page).toHaveURL(/\/settings\/close-friends$/);
    await expect(page.locator(`a[href="/u/${friend.handle}"]`).first()).toBeVisible();
    expect(calls).toBe(1);
  });

  test('a tag page lists its posts and can be followed', async ({ page }) => {
    const account = await createVerifiedAccount('e2etagf');
    const tag = `nxtag${Date.now().toString(36)}`;
    const body = `Trying out #${tag} today`;
    const token = await tokenFor(account);
    await apiAs(token, 'POST', '/api/v1/posts', { body, audience: 'PUBLIC' });
    const summary = () =>
      apiAs<{ tag: string; following: boolean }>(token, 'GET', `/api/v1/hashtags/${tag}`);

    await signIn(page, account);
    await page.goto(`/tags/${tag}`);
    const main = page.locator('main#main');
    await expect(
      main.getByRole('heading', { level: 1, name: `#${tag}`, exact: true }),
    ).toBeVisible();
    // Retried with a reload in case the tag is recorded after the publish returns.
    await expect(async () => {
      await page.reload();
      await expect(main.getByText(body, { exact: true })).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });

    const follow = main.getByRole('button', { name: `Follow #${tag}`, exact: true });
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
    expect(await summary()).toMatchObject({ tag, following: false });
    await follow.click();
    await expect(follow).toHaveAttribute('aria-pressed', 'true');
    expect(await summary()).toMatchObject({ tag, following: true });
    await page.reload();
    await expect(main.getByRole('button', { name: `Follow #${tag}`, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await follow.click();
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
    expect(await summary()).toMatchObject({ tag, following: false });
  });

  test('post insights are shown to the author and to nobody else', async ({ page }) => {
    const author = await createVerifiedAccount('e2einsa');
    const reader = await createVerifiedAccount('e2einsr');
    const post = await apiAs<{ id: string }>(await tokenFor(author), 'POST', '/api/v1/posts', {
      body: 'Numbers, please',
      audience: 'PUBLIC',
    });

    await signIn(page, author);
    await page.goto(`/p/${post.id}`);
    const insights = page.getByRole('region', { name: 'Post insights' });
    await expect(insights).toBeVisible();
    await expect(insights.getByText('Reactions')).toBeVisible();

    await page.context().clearCookies();
    await signIn(page, reader);
    await page.goto(`/p/${post.id}`);
    await expect(page.locator('#main').getByText('Numbers, please', { exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Post insights' })).toHaveCount(0);
  });

  test('an ordinary account is not offered scheduling', async ({ page }) => {
    // A new account holds the USER role, which lacks posts:schedule:write:own, so /users/me reports
    // canSchedulePosts: false and the composer hides the option.
    const account = await createVerifiedAccount('e2enosch');
    await signIn(page, account);
    await page.goto('/feed');
    await expect(page.getByRole('button', { name: 'Add location' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Schedule', exact: true })).toHaveCount(0);
  });
});
