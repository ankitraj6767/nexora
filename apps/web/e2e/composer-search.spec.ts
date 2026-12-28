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
    // Each disposable account carries its own 12-hex suffix. Keep a genuinely partial
    // query, but never share the time prefix of an earlier attempt's fixture tag.
    const tagPrefix = `pwtag${account.handle.slice(-12)}`;
    const tag = `${tagPrefix}topic`;
    const body = `Tagged post #${tag}`;
    const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
      body,
      audience: 'PUBLIC',
    });
    await eventually(async () => {
      const results = await apiAs<{ results: { type: string; title: string }[] }>(
        token,
        'GET',
        `/api/v1/search/hashtags?q=${tagPrefix}`,
      );
      return results.results.some((row) => row.type === 'HASHTAG' && row.title === tag);
    });

    await signIn(page, account);
    const composer = page.getByPlaceholder("What's happening?");
    await composer.click();
    await page.keyboard.type(`More about #${tagPrefix}`);
    const option = page.getByRole('option', { name: new RegExp(`#${tag}`) });
    await expect(option).toBeVisible({ timeout: 10_000 });
    await option.click();
    await expect(composer).toHaveValue(`More about #${tag} `);

    // The tag page, reached from the search box's own suggestions.
    await page.goto('/search');
    const main = page.locator('main#main');
    const box = main.getByRole('combobox', { name: /search/i });
    await expect(box).toBeEnabled();
    const prefix = `#${tagPrefix}`;
    const recent = () =>
      apiAs<{ query: string; searchedAt: string }[]>(token, 'GET', '/api/v1/search/recent');
    const originalHistory = await recent();
    expect(originalHistory.some((row) => row.query === prefix || row.query === tag)).toBe(false);
    await expect(box).toHaveValue('');
    await box.pressSequentially(prefix);
    await expect(box).toHaveValue(prefix);
    await expect(box).toHaveAttribute('aria-expanded', 'true', { timeout: 10_000 });
    const options = main.getByRole('listbox', { name: 'Search suggestions', exact: true });
    const intended = options.getByRole('option', { name: new RegExp(`#${tag}(?:\\s|$)`) });
    await expect(intended).toHaveCount(1);
    await expect(intended).toBeVisible();
    const intendedId = await intended.getAttribute('id');
    if (!intendedId) throw Error('The fixture suggestion has no option id');
    await expect(box).toBeFocused();
    // Navigate the actual list with the keyboard, not an assumed rank or pointer selection.
    const optionCount = await options.getByRole('option').count();
    for (let step = 0; step < optionCount; step++) {
      await page.keyboard.press('ArrowDown');
      if ((await box.getAttribute('aria-activedescendant')) === intendedId) break;
    }
    await expect(box).toHaveAttribute('aria-activedescendant', intendedId);
    await expect(intended).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/tags/${tag}$`));
    await expect(
      main.getByRole('heading', { level: 1, name: `#${tag}`, exact: true }),
    ).toBeVisible();
    // A selected type-ahead suggestion opens its known tag route, not a results search.
    expect(await recent()).toEqual(originalHistory);
    // A streamed copy outside committed main is not a second visible timeline post.
    const taggedPost = main.getByRole('article').filter({ hasText: body });
    await expect(async () => {
      await page.reload();
      await expect(taggedPost).toHaveCount(1, { timeout: 2_000 });
      const renderedBody = taggedPost.getByText(new RegExp(`^${body}$`));
      await expect(renderedBody).toHaveCount(1, { timeout: 2_000 });
      await expect(renderedBody).toBeVisible({ timeout: 2_000 });
      await expect(renderedBody).toHaveText(body);
    }).toPass({ timeout: 30_000 });
    // The timestamp also opens this post; select the actual comments control.
    const commentsLink = taggedPost.getByRole('link', { name: 'comments', exact: true });
    await expect(commentsLink).toHaveCount(1);
    await expect(commentsLink).toBeVisible();
    await expect(commentsLink).toHaveAttribute('href', `/p/${post.id}`);
    // And the hashtag in the post body links back to the same page.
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
