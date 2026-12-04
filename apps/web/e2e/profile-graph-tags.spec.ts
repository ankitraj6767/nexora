import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor, userIdFor } from './helpers/graph';
import { apiAs } from './helpers/api';

/**
 * Display name editing, graph-list paging, hashtag pages, post insights and the composer's schedule option.
 *
 * Each is set up over the API and checked in the browser, so a failure points at the surface under test rather
 * than at the UI that would otherwise have been driven to get there.
 */
test.describe('profile, graph lists, tags and insights', () => {
  test('the display name can be changed, and a blank one is refused beside the field', async ({
    page,
  }) => {
    const account = await createVerifiedAccount('e2ename');
    await signIn(page, account);
    await page.goto('/settings/profile');

    const name = page.getByLabel('Display name', { exact: true });
    // Whitespace passes `required` in the browser and is stripped to nothing by the server: BLANK.
    await name.fill('   ');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Enter a name to show on your profile.')).toBeVisible();
    await expect(name).toHaveAttribute('aria-invalid', 'true');

    const renamed = `Renamed ${account.handle.slice(-6)}`;
    await name.fill(renamed);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Saved.')).toBeVisible();
    await page.goto(`/u/${account.handle}`);
    await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible();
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
    await expect(page.getByText('Search is not available right now. Try again.')).toBeVisible();

    const search = page.getByRole('search');
    const query = search.getByRole('searchbox', { name: 'Search people to add' });
    await expect(query).toHaveValue('');
    await query.fill('monsoon');
    await search.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/close-friends\?q=monsoon$/);
    await expect(query).toHaveValue('monsoon');
    await expect(page.getByRole('heading', { level: 1, name: 'Close friends' })).toBeVisible();
  });

  test('a tag page lists its posts and can be followed', async ({ page }) => {
    const account = await createVerifiedAccount('e2etagf');
    const tag = `nxtag${Date.now().toString(36)}`;
    const body = `Trying out #${tag} today`;
    await apiAs(await tokenFor(account), 'POST', '/api/v1/posts', { body, audience: 'PUBLIC' });

    await signIn(page, account);
    await page.goto(`/tags/${tag}`);
    await expect(page.getByRole('heading', { level: 1, name: `#${tag}` })).toBeVisible();
    // Retried with a reload in case the tag is recorded after the publish returns.
    await expect(async () => {
      await page.reload();
      await expect(page.getByText(body)).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });

    const follow = page.getByRole('button', { name: `Follow #${tag}` });
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
    await follow.click();
    await expect(follow).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(page.getByRole('button', { name: `Follow #${tag}` })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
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
