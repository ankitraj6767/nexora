import { test, expect, type Page } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

/**
 * Post interactions: the full reaction picker, who reacted, polls and reposting.
 *
 * Posts are created over the API — the composer has its own coverage — and read from the post page, which does
 * not depend on feed fan-out timing.
 */
async function reactionState(token: string, postId: string) {
  return apiAs<{ total: number; ownReaction?: string; breakdown: Record<string, number> }>(
    token,
    'GET',
    `/api/v1/reactions/POST/${postId}`,
  );
}

function awaitAction(page: Page) {
  return page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/p/'),
  );
}

test.describe('post interactions', () => {
  test('any configured reaction can be chosen from the keyboard, and who reacted is listed by type', async ({
    page,
  }) => {
    test.slow();
    const author = await createVerifiedAccount('e2erxa');
    const reader = await createVerifiedAccount('e2erxb');
    const authorToken = await tokenFor(author);
    const readerToken = await tokenFor(reader);
    const post = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
      body: `React to me ${Date.now()}`,
      audience: 'PUBLIC',
    });

    await signIn(page, reader);
    await page.goto(`/p/${post.id}`);

    // The picker opens from its own button (hover and long-press are shortcuts, never the only way).
    const chooser = page.getByRole('button', { name: 'Choose a reaction' });
    await chooser.click();
    const picker = page.getByRole('toolbar', { name: 'Choose a reaction' });
    await expect(picker).toBeVisible();
    // Every type from /meta/reaction-types is offered.
    const types = await apiAs<{ key: string }[]>(null, 'GET', '/api/v1/meta/reaction-types');
    await expect(picker.getByRole('button')).toHaveCount(types.length);

    // Arrow keys move; Enter picks. From the first option, one step right is the second type.
    await picker.getByRole('button').first().focus();
    await page.keyboard.press('ArrowRight');
    const settled = awaitAction(page);
    await page.keyboard.press('Enter');
    await settled;
    await expect(page.getByRole('button', { name: 'Remove your reaction' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect
      .poll(async () => (await reactionState(readerToken, post.id)).ownReaction)
      .toBe(types[1]?.key);

    // Who reacted: the count opens a dialog with a tab for the type used, listing the reader.
    await page.getByRole('button', { name: /1 reaction/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Reactions' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('tab', { name: /All/ })).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByRole('link', { name: new RegExp(reader.displayName) })).toBeVisible();
    await expect(dialog.getByRole('tab')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Another participant's persisted reaction must survive our exact switch and removal.
    await apiAs(authorToken, 'PUT', `/api/v1/reactions/POST/${post.id}`, {
      reactionType: types[0]!.key,
    });
    await page.reload();
    await expect(page.getByRole('button', { name: /2 reactions/ })).toBeVisible();
    await chooser.click();
    const switchSettled = awaitAction(page);
    await picker.getByRole('button').first().click();
    await switchSettled;
    await expect(page.getByRole('button', { name: 'Remove your reaction' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect
      .poll(async () => reactionState(readerToken, post.id))
      .toMatchObject({ total: 2, ownReaction: types[0]!.key, breakdown: { [types[0]!.key]: 2 } });
    await expect(page.getByRole('button', { name: /2 reactions/ })).toBeVisible();
    const removal = awaitAction(page);
    await page.getByRole('button', { name: 'Remove your reaction' }).click();
    await removal;
    await expect(page.getByRole('button', { name: 'Like this post' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(page.getByRole('button', { name: /1 reaction/ })).toBeVisible();
    expect((await reactionState(readerToken, post.id)).ownReaction ?? null).toBeNull();
    expect(await reactionState(authorToken, post.id)).toMatchObject({
      total: 1,
      ownReaction: types[0]!.key,
    });
    await page.reload();
    await expect(page.getByRole('button', { name: 'Like this post' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(page.getByRole('button', { name: /1 reaction/ })).toBeVisible();
  });

  test('a failed reaction rolls back to the confirmed state', async ({ page }) => {
    test.slow();
    const author = await createVerifiedAccount('e2erba');
    const authorToken = await tokenFor(author);
    const post = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
      body: `Rollback ${Date.now()}`,
      audience: 'PUBLIC',
    });
    await signIn(page, author);
    await page.goto(`/p/${post.id}`);
    // The server action fails: no unconfirmed state may stick or permit automatic replay.
    await page.route(`**/p/${post.id}`, async (route) => {
      if (route.request().method() === 'POST') {
        await route.abort('failed');
      } else {
        await route.continue();
      }
    });
    await page.getByRole('button', { name: 'Like this post' }).click();
    await expect(page.getByRole('button', { name: 'Like this post' })).toHaveAttribute(
      'aria-pressed',
      'false',
      { timeout: 15_000 },
    );
    expect((await reactionState(authorToken, post.id)).total).toBe(0);
    await expect(page.getByRole('link', { name: 'Review post', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Like this post' })).toBeDisabled();
  });

  test('a poll is created from the composer and shown on the post', async ({ page }) => {
    test.slow();
    const account = await createVerifiedAccount('e2epoll');
    await signIn(page, account);
    const question = `Tea or coffee ${Date.now()}`;
    await page.getByRole('button', { name: 'Add a poll' }).click();
    // A poll and photos are exclusive: adding photos is disabled while the poll is open.
    await expect(page.getByRole('button', { name: /add photos/i })).toBeDisabled();
    await page.getByLabel('Question (optional)').fill(question);
    await page.getByLabel('Option 1', { exact: true }).fill('Tea');
    await page.getByLabel('Option 2', { exact: true }).fill('Coffee');
    await page.getByRole('button', { name: 'Add an option' }).click();
    await page.getByLabel('Option 3', { exact: true }).fill('Neither');
    await page.getByRole('button', { name: /^post$/i }).click();
    await expect(page.getByRole('button', { name: 'Add a poll' })).toBeEnabled({ timeout: 15_000 });
    const feedPoll = page.getByRole('main').getByRole('article').filter({ hasText: question });
    await expect(feedPoll.getByText(question, { exact: true })).toBeVisible();
    await expect(feedPoll.getByText('Neither', { exact: true })).toBeVisible();

    const token = await tokenFor(account);
    const me = await apiAs<{ userId: string }>(token, 'GET', '/api/v1/users/me');
    const posts = await apiAs<{ id: string; poll?: { question?: string; options: unknown[] } }[]>(
      token,
      'GET',
      `/api/v1/posts/by/${me.userId}?limit=5`,
    );
    const created = posts.find((post) => post.poll?.question === question);
    expect(created?.poll?.options).toHaveLength(3);

    await page.goto(`/p/${created?.id}`);
    const detailPoll = page
      .getByRole('main')
      .getByRole('article')
      .getByRole('region', { name: question, exact: true });
    await expect(detailPoll.getByText(question, { exact: true })).toBeVisible();
    await expect(detailPoll.getByRole('radio', { name: 'Neither' })).toBeVisible();
    await expect(detailPoll.getByText(/0 votes/)).toBeVisible();
  });

  test('the composer opens the exact published poll', async ({ page }) => {
    test.slow();
    const account = await createVerifiedAccount('e2epollreceipt');
    const token = await tokenFor(account);
    const me = await apiAs<{ userId: string }>(token, 'GET', '/api/v1/users/me');
    await signIn(page, account);
    const question = `Weekend plans ${Date.now()}`;
    await page.getByRole('button', { name: 'Add a poll' }).click();
    await page.getByLabel('Question (optional)').fill(question);
    await page.getByLabel('Option 1', { exact: true }).fill('Read');
    await page.getByLabel('Option 2', { exact: true }).fill('Walk');
    await page.getByRole('button', { name: /^post$/i }).click();

    const receipt = page.getByRole('link', { name: 'Open your post', exact: true });
    await expect(receipt).toBeVisible();
    const posts = await apiAs<{ id: string; poll?: { question?: string } }[]>(
      token,
      'GET',
      `/api/v1/posts/by/${me.userId}?limit=5`,
    );
    const exact = posts.filter((post) => post.poll?.question === question);
    expect(exact).toHaveLength(1);
    await expect(receipt).toHaveAttribute('href', `/p/${exact[0]?.id}`);
    await receipt.click();
    const ballot = page.getByRole('region', { name: question, exact: true });
    await expect(ballot.getByRole('radio', { name: 'Walk' })).toBeVisible();
  });

  test('a post can be reposted from the share dialog', async ({ page }) => {
    test.slow();
    const author = await createVerifiedAccount('e2eshra');
    const reader = await createVerifiedAccount('e2eshrb');
    const post = await apiAs<{ id: string }>(await tokenFor(author), 'POST', '/api/v1/posts', {
      body: `Share me ${Date.now()}`,
      audience: 'PUBLIC',
    });
    await signIn(page, reader);
    await page.goto(`/p/${post.id}`);
    await page.getByRole('button', { name: /^Share/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Share this post' });
    await expect(dialog.getByRole('button', { name: 'Copy link' })).toBeVisible();
    await dialog.getByLabel('Who can see your repost').selectOption('PUBLIC');
    await dialog.getByRole('button', { name: 'Repost', exact: true }).click();
    await expect(
      dialog.getByText('Your repost is confirmed. It may already have existed.', { exact: true }),
    ).toBeVisible({ timeout: 15_000 });

    const readerToken = await tokenFor(reader);
    const me = await apiAs<{ userId: string }>(readerToken, 'GET', '/api/v1/users/me');
    const mine = await apiAs<
      {
        id: string;
        authorId: string;
        kind: string;
        isOwn: boolean;
        audience: string;
        originalPost?: { id?: string; unavailable: boolean };
      }[]
    >(readerToken, 'GET', `/api/v1/posts/by/${me.userId}?limit=5`);
    const exact = mine.filter((item) => item.originalPost?.id === post.id);
    expect(exact).toHaveLength(1);
    expect(exact[0]).toMatchObject({
      authorId: me.userId,
      isOwn: true,
      kind: 'REPOST',
      originalPost: { id: post.id, unavailable: false },
    });
    await expect(
      dialog.getByRole('link', { name: 'Review your post', exact: true }),
    ).toHaveAttribute('href', `/p/${exact[0]?.id}`);
  });
});
