import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs, eventually } from './helpers/api';

/**
 * Type-ahead in the composer and the search box, the hashtag page, and custom audiences.
 *
 * People suggestions come from the people index, which a reconciliation loop fills a few minutes after an account
 * registers, so the mention test types a prefix the suite's own earlier accounts guarantee (`e2`). Hashtags are
 * indexed on post creation, so those tests make their own tag.
 */
test.describe('composer and search suggestions', () => {
  test('@mentions suggest people and are inserted from the keyboard', async ({ page }) => {
    test.slow();
    const account = await createVerifiedAccount('e2ement');
    await signIn(page, account);
    const composer = page.getByPlaceholder("What's happening?");
    await composer.fill('Hello @e2');
    // `fill` sets the value without moving the caret through it; a real keystroke triggers the lookup.
    await composer.press('End');
    await page.keyboard.type('e');
    const list = page.getByRole('listbox', { name: 'Suggestions' });
    await expect(list).toBeVisible({ timeout: 10_000 });
    await expect(composer).toHaveAttribute('aria-activedescendant', /option-0$/);
    await page.keyboard.press('ArrowDown');
    await expect(composer).toHaveAttribute('aria-activedescendant', /option-1$/);
    await page.keyboard.press('Enter');
    await expect(list).toBeHidden();
    await expect(composer).toHaveValue(/^Hello @e2e[a-z0-9_.]+ $/);
  });

  test('hashtags suggest from the index, link to their page, and the page lists the post', async ({
    page,
  }) => {
    test.slow();
    const account = await createVerifiedAccount('e2etag');
    const token = await tokenFor(account);
    const tag = `pwtag${Date.now().toString(36)}`;
    const body = `Tagged post #${tag}`;
    await apiAs(token, 'POST', '/api/v1/posts', { body, audience: 'PUBLIC' });
    await eventually(async () => {
      const results = await apiAs<{ results: unknown[] }>(
        token,
        'GET',
        `/api/v1/search/hashtags?q=${tag.slice(0, 8)}`,
      );
      return results.results.length > 0;
    });

    await signIn(page, account);
    const composer = page.getByPlaceholder("What's happening?");
    await composer.click();
    await page.keyboard.type(`More about #${tag.slice(0, 8)}`);
    const option = page.getByRole('option', { name: new RegExp(`#${tag}`) });
    await expect(option).toBeVisible({ timeout: 10_000 });
    await option.click();
    await expect(composer).toHaveValue(`More about #${tag} `);

    // The tag page, reached from the search box's own suggestions.
    await page.goto('/search');
    const box = page.locator('main#main').getByRole('combobox', { name: /search/i });
    await expect(box).toBeEnabled();
    const prefix = `#${tag.slice(0, 8)}`;
    const recent = () =>
      apiAs<{ query: string; searchedAt: string }[]>(token, 'GET', '/api/v1/search/recent');
    const originalHistory = await recent();
    expect(originalHistory.some((row) => row.query === prefix || row.query === tag)).toBe(false);
    await box.fill(prefix);
    await expect(box).toHaveAttribute('aria-expanded', 'true', { timeout: 10_000 });
    await expect(
      page.locator('main#main').getByRole('option', { name: new RegExp(`#${tag}`) }),
    ).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/tags/${tag}$`));
    await expect(page.getByRole('heading', { level: 1, name: `#${tag}` })).toBeVisible();
    // A selected type-ahead suggestion opens its known tag route, not a results search.
    expect(await recent()).toEqual(originalHistory);
    await expect(async () => {
      await page.reload();
      await expect(page.getByText(body)).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    // And the hashtag in the post body links back to the same page.
    const taggedPost = page.getByRole('main').getByRole('article').filter({ hasText: body });
    await expect(taggedPost.getByRole('link', { name: `#${tag}`, exact: true })).toHaveAttribute(
      'href',
      `/tags/${tag}`,
    );
  });

  test('search has community and page tabs backed by their own endpoints', async ({ page }) => {
    const account = await createVerifiedAccount('e2estab');
    await signIn(page, account);
    await page.goto('/search?q=open&tab=communities');
    const main = page.getByRole('main');
    const filters = main.getByRole('navigation', { name: 'Search filters' });
    await expect(filters.getByRole('link', { name: 'Communities' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    // The framework's route announcer sits outside main. A search failure is in main.
    await expect(main.getByRole('alert')).toHaveCount(0);
    await filters.getByRole('link', { name: 'Pages' }).click();
    await expect(filters.getByRole('link', { name: 'Pages' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(main.getByRole('alert')).toHaveCount(0);
  });

  test('a custom audience is picked from friends and followers and posts as CUSTOM', async ({
    page,
  }) => {
    test.slow();
    const author = await createVerifiedAccount('e2ecusa');
    const follower = await createVerifiedAccount('e2ecusb');
    const authorToken = await tokenFor(author);
    const followerToken = await tokenFor(follower);
    const authorMe = await apiAs<{ userId: string }>(authorToken, 'GET', '/api/v1/users/me');
    await apiAs(followerToken, 'POST', `/api/v1/graph/follows/${authorMe.userId}`);

    await signIn(page, author);
    const body = `For one person ${Date.now()}`;
    await page.getByPlaceholder("What's happening?").fill(body);
    await page.getByLabel('Who can see this').selectOption('CUSTOM');
    const dialog = page.getByRole('dialog', { name: 'Choose who can see this' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('checkbox', { name: new RegExp(follower.handle) }).check();
    await expect(dialog.getByText('1 person picked')).toBeVisible();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: '1 person picked' })).toBeVisible();
    await page.getByRole('button', { name: /^post$/i }).click();
    await expect(page.getByPlaceholder("What's happening?")).toHaveValue('', { timeout: 15_000 });

    const posts = await apiAs<{ body: string; audience: string }[]>(
      authorToken,
      'GET',
      `/api/v1/posts/by/${authorMe.userId}?limit=5`,
    );
    expect(posts.find((post) => post.body === body)?.audience).toBe('CUSTOM');
  });
});
