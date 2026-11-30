import { test, expect, type Page } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

/**
 * Comment order (`?sort=` on the thread) and pinning (`PUT /comments/{id}/pin`), from the post page.
 *
 * Comments are written over the API so their order is known; the thread's rendered order and the server's
 * `pinned` flag are then checked against each other.
 */
function commentThread(page: Page) {
  return page.getByRole('main').locator('section[aria-labelledby="comments-heading"]');
}

function commentBodies(page: Page) {
  return commentThread(page).locator('article p.whitespace-pre-wrap');
}

test.describe('comments: sort and pin', () => {
  test('the author sorts the thread and pins a comment, which leads every order', async ({
    page,
  }) => {
    test.slow();
    const author = await createVerifiedAccount('e2ecpa');
    const commenter = await createVerifiedAccount('e2ecpb');
    const authorToken = await tokenFor(author);
    const commenterToken = await tokenFor(commenter);
    const post = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/posts', {
      body: `Discuss ${Date.now()}`,
      audience: 'PUBLIC',
    });
    const first = await apiAs<{ id: string }>(
      commenterToken,
      'POST',
      `/api/v1/posts/${post.id}/comments`,
      { body: 'The first comment' },
    );
    // Distinct creation instants, so oldest and newest cannot tie.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await apiAs(commenterToken, 'POST', `/api/v1/posts/${post.id}/comments`, {
      body: 'The second comment',
    });

    await signIn(page, author);
    await page.goto(`/p/${post.id}`);

    // Default is oldest first.
    const sort = commentThread(page).getByRole('navigation', { name: 'Sort comments' });
    await expect(sort.getByRole('link', { name: 'Oldest' })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(commentBodies(page).first()).toHaveText('The first comment');

    // Newest first, through the link row (keyboard-reachable, no select that navigates on arrow).
    await sort.getByRole('link', { name: 'Newest' }).click();
    await page.waitForURL(`**/p/${post.id}?sort=NEWEST`);
    await expect(commentBodies(page).first()).toHaveText('The second comment');

    // Pin the older comment: it now leads even the newest-first order.
    const firstArticle = commentThread(page).locator('article', { hasText: 'The first comment' });
    await firstArticle.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect(firstArticle.getByText('Pinned', { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(commentBodies(page).first()).toHaveText('The first comment');
    await expect
      .poll(async () => {
        const thread = await apiAs<{ id: string; pinned: boolean }[]>(
          authorToken,
          'GET',
          `/api/v1/posts/${post.id}/comments?sort=NEWEST`,
        );
        return thread.find((comment) => comment.id === first.id)?.pinned;
      })
      .toBe(true);

    // And unpin.
    await firstArticle.getByRole('button', { name: 'Unpin' }).click();
    await expect(firstArticle.getByText('Pinned', { exact: true })).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(firstArticle).toBeVisible();
    await expect(firstArticle.getByRole('button', { name: 'Pin', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(commentBodies(page).first()).toHaveText('The second comment');
    await expect(page).toHaveURL(`/p/${post.id}?sort=NEWEST`);

    // Replacing one pinned root clears the old root without losing the active order.
    await firstArticle.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect(firstArticle.getByText('Pinned', { exact: true })).toBeVisible();
    const secondArticle = commentThread(page).locator('article', { hasText: 'The second comment' });
    await secondArticle.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect(secondArticle.getByText('Pinned', { exact: true })).toBeVisible();
    await expect(firstArticle).toBeVisible();
    await expect(firstArticle.getByRole('button', { name: 'Pin', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(commentThread(page).getByText('Pinned', { exact: true })).toHaveCount(1);
    await expect(commentBodies(page).first()).toHaveText('The second comment');
    await expect(page).toHaveURL(`/p/${post.id}?sort=NEWEST`);
  });

  test('only the post author is offered Pin', async ({ page }) => {
    test.slow();
    const author = await createVerifiedAccount('e2ecpo');
    const reader = await createVerifiedAccount('e2ecpr');
    const post = await apiAs<{ id: string }>(await tokenFor(author), 'POST', '/api/v1/posts', {
      body: `Mine to pin ${Date.now()}`,
      audience: 'PUBLIC',
    });
    await apiAs(await tokenFor(reader), 'POST', `/api/v1/posts/${post.id}/comments`, {
      body: 'A reader comment',
    });

    await signIn(page, reader);
    await page.goto(`/p/${post.id}`);
    await expect(commentThread(page).getByText('A reader comment', { exact: true })).toBeVisible();
    await expect(commentThread(page).getByRole('button', { name: 'Pin', exact: true })).toHaveCount(
      0,
    );
  });
});
