import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';
import type { CommentView, MetaConfig } from '@/lib/types';

test('a committed lost comment receipt keeps the draft locked and independent thread review; confirmed reply retains exact parent', async ({
  page,
  context,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Disposable synthetic comments only',
  );
  test.slow();
  const account = await createVerifiedAccount('e2ecommentreceipt');
  const token = await tokenFor(account);
  const viewerId = await userIdFor(token);
  const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
    body: 'Synthetic comment receipt post',
    audience: 'PUBLIC',
  });
  const text = 'Synthetic committed comment receipt ' + Date.now();
  await signIn(page, account);
  await page.goto(`/p/${post.id}`);
  const main = page.locator('main#main');
  const config = await apiAs<MetaConfig>(null, 'GET', '/api/v1/meta/config');
  // This fixture never enables GIF writes; an existing capability governs whether the picker is actually offered.
  const addGif = main.getByRole('button', { name: 'Add GIF', exact: true });
  if (config.capabilities?.gifComments === true) await expect(addGif).toBeVisible();
  else await expect(addGif).toHaveCount(0);
  const field = main.getByRole('textbox', { name: 'Write a comment' });
  await field.fill(text);
  let writes = 0;
  await page.route(`**/p/${post.id}`, async (route) => {
    if (route.request().method() !== 'POST' || !route.request().postData()?.includes(text)) {
      await route.continue();
      return;
    }
    writes++;
    const response = await route.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await route.abort('failed');
  });
  const submit = main.getByRole('button', { name: 'Comment', exact: true });
  await submit.click();
  await expect(
    main.getByText(
      'We couldn’t confirm whether your comment was posted. Your draft is still here.',
      { exact: false },
    ),
  ).toBeVisible();
  await expect(field).toHaveValue(text);
  await expect(submit).toBeDisabled();
  expect(writes).toBe(1);
  const comments = await apiAs<CommentView[]>(
    token,
    'GET',
    `/api/v1/posts/${post.id}/comments?sort=OLDEST`,
  );
  const matches = comments.filter(({ body }) => body === text);
  expect(matches).toHaveLength(1);
  expect(matches[0]).toMatchObject({
    postId: post.id,
    authorId: viewerId,
    isOwn: true,
    state: 'PUBLISHED',
  });
  const reviewPromise = context.waitForEvent('page');
  await main
    .getByRole('link', { name: 'Review the thread (opens in a new tab)', exact: true })
    .click();
  const review = await reviewPromise;
  await expect(review.getByRole('main').getByText(text, { exact: true })).toBeVisible();
  await review.close();
  expect(writes).toBe(1);
  await page.reload();
  const row = main.getByRole('article').filter({ hasText: text });
  await row.getByRole('button', { name: 'Reply', exact: true }).click();
  const replyField = row.getByRole('textbox', { name: 'Write a reply' });
  const reply = 'Exact synthetic reply ' + Date.now();
  const replyGif = row.getByRole('button', { name: 'Add GIF', exact: true });
  if (config.capabilities?.gifComments === true) await expect(replyGif).toBeVisible();
  else await expect(replyGif).toHaveCount(0);
  await replyField.fill(reply);
  await replyField.locator('..').getByRole('button', { name: 'Reply', exact: true }).click();
  await expect(row.getByText(reply, { exact: true })).toBeVisible();
  const persisted = await apiAs<CommentView[]>(
    token,
    'GET',
    `/api/v1/posts/${post.id}/comments?sort=OLDEST`,
  );
  const root = persisted.find(({ id }) => id === matches[0]?.id);
  expect(root?.replies?.filter(({ body }) => body === reply)).toHaveLength(1);
  expect(root?.replies?.find(({ body }) => body === reply)).toMatchObject({
    postId: post.id,
    parentCommentId: root?.id,
    authorId: viewerId,
    isOwn: true,
  });
  expect(writes).toBe(1);
});
