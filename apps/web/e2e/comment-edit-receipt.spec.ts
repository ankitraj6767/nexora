import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';
import type { CommentView } from '@/lib/types';

test('comment author edits exact text with reply preserved; a committed lost re-screened edit keeps the draft and review is truthful', async ({
  page,
  context,
  browser,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Disposable synthetic comments only',
  );
  test.slow();
  const postAuthor = await createVerifiedAccount('e2ecmteauthor');
  const writer = await createVerifiedAccount('e2ecmtewriter');
  const ownerToken = await tokenFor(postAuthor),
    writerToken = await tokenFor(writer);
  const meta = await apiAs<{ commentEditWindowSeconds: number }>(
    null,
    'GET',
    '/api/v1/meta/config',
  );
  expect(meta.commentEditWindowSeconds).toBeGreaterThan(0);
  const post = await apiAs<{ id: string }>(ownerToken, 'POST', '/api/v1/posts', {
    body: 'Synthetic comment edit post',
    audience: 'PUBLIC',
  });
  const original = 'Original synthetic author comment';
  const comment = await apiAs<CommentView>(
    writerToken,
    'POST',
    `/api/v1/posts/${post.id}/comments`,
    { body: original },
  );
  const reply = await apiAs<CommentView>(ownerToken, 'POST', `/api/v1/posts/${post.id}/comments`, {
    body: 'Synthetic reply that must survive',
    parentCommentId: comment.id,
  });
  await signIn(page, writer);
  await page.goto(`/p/${post.id}`);
  const main = page.locator('main#main');
  const row = main.getByRole('article').filter({ hasText: original });
  await row.getByRole('button', { name: 'Edit comment', exact: true }).click();
  const edited = 'Revised synthetic author comment';
  const editor = row.getByRole('textbox', { name: 'Edit comment text' });
  await editor.fill(edited);
  await row.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(main.getByText(edited, { exact: true })).toBeVisible();
  // A fresh visible body is insufficient: the normal first action must settle its exact receipt
  // and close the editor before a second legitimate mutation is attempted.
  await expect(main.getByRole('textbox', { name: 'Edit comment text', exact: true })).toHaveCount(
    0,
  );
  await expect(
    main
      .getByRole('article')
      .filter({ hasText: edited })
      .getByRole('button', { name: 'Edit comment', exact: true }),
  ).toBeEnabled();
  await expect(main.getByText('Synthetic reply that must survive', { exact: true })).toBeVisible();
  const thread = () =>
    apiAs<CommentView[]>(writerToken, 'GET', `/api/v1/posts/${post.id}/comments?sort=OLDEST`);
  let current = (await thread()).find(({ id }) => id === comment.id);
  expect(current).toMatchObject({
    id: comment.id,
    postId: post.id,
    body: edited,
    isOwn: true,
    state: 'PUBLISHED',
  });
  expect(current?.editedAt).toBeTruthy();
  expect(current?.replies?.some(({ id }) => id === reply.id)).toBe(true);
  const ownerContext = await browser.newContext();
  try {
    const ownerPage = await ownerContext.newPage();
    await signIn(ownerPage, postAuthor);
    await ownerPage.goto(`/p/${post.id}`);
    await expect(
      ownerPage
        .getByRole('article')
        .filter({ hasText: edited })
        .getByRole('button', { name: 'Edit comment', exact: true }),
    ).toHaveCount(0);
  } finally {
    await ownerContext.close();
  }
  // The real existing comment is re-screened when its text changes.
  const marker = 'fixtureholdword';
  await apiAs(ownerToken, 'PATCH', '/api/v1/comments/controls', { blockedKeywords: [marker] });
  const revised = 'Re-screened synthetic comment ' + marker;
  const editedRow = main.getByRole('article').filter({ hasText: edited });
  await editedRow.getByRole('button', { name: 'Edit comment', exact: true }).click();
  const secondEditor = editedRow.getByRole('textbox', { name: 'Edit comment text' });
  await secondEditor.fill(revised);
  let writes = 0;
  await page.route(`**/p/${post.id}`, async (route) => {
    if (route.request().method() !== 'POST' || !route.request().postData()?.includes(revised)) {
      await route.continue();
      return;
    }
    writes++;
    const result = await route.fetch({ maxRedirects: 0 });
    expect(result.status()).toBe(200);
    await route.abort('failed');
  });
  const save = editedRow.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(editedRow.getByRole('alert')).toContainText(
    'We couldn’t confirm this comment change.',
  );
  await expect(secondEditor).toHaveValue(revised);
  await expect(save).toBeDisabled();
  expect(writes).toBe(1);
  current = (await thread()).find(({ id }) => id === comment.id);
  expect(current).toMatchObject({
    id: comment.id,
    body: revised,
    state: 'HELD',
    pendingReview: true,
    isOwn: true,
  });
  const held = await apiAs<CommentView[]>(
    ownerToken,
    'GET',
    `/api/v1/posts/${post.id}/comments/held`,
  );
  expect(held.some(({ id, body }) => id === comment.id && body === revised)).toBe(true);
  const reviewPromise = context.waitForEvent('page');
  await editedRow
    .getByRole('link', { name: 'Review the thread (opens in a new tab)', exact: true })
    .click();
  const review = await reviewPromise;
  await expect(review.getByRole('main').getByText(revised, { exact: true })).toBeVisible();
  await expect(
    review
      .getByRole('main')
      .getByText('Waiting for the author to approve. Only you can see this.', { exact: true }),
  ).toBeVisible();
  await review.close();
  expect(writes).toBe(1);
});
