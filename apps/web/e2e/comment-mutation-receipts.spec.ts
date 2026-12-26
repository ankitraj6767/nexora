import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { tokenFor } from './helpers/graph';
import type { CommentView, ReactionState } from '@/lib/types';

test('exact comment reaction receipt, silent hide and own deletion reconcile without ambiguous repetition', async ({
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
  const owner = await createVerifiedAccount('e2ecmtowner');
  const commenter = await createVerifiedAccount('e2ecmtwriter');
  const reader = await createVerifiedAccount('e2ecmtreader');
  const ownerToken = await tokenFor(owner),
    commenterToken = await tokenFor(commenter),
    readerToken = await tokenFor(reader);
  const post = await apiAs<{ id: string }>(ownerToken, 'POST', '/api/v1/posts', {
    body: 'Synthetic comment mutation post',
    audience: 'PUBLIC',
  });
  const text = 'Synthetic visible comment for reaction and hide';
  const comment = await apiAs<{ id: string }>(
    commenterToken,
    'POST',
    `/api/v1/posts/${post.id}/comments`,
    { body: text },
  );
  const ownDelete = 'Synthetic second comment for own deletion';
  const second = await apiAs<{ id: string }>(
    commenterToken,
    'POST',
    `/api/v1/posts/${post.id}/comments`,
    { body: ownDelete },
  );
  const state = () =>
    apiAs<ReactionState>(ownerToken, 'GET', `/api/v1/reactions/COMMENT/${comment.id}`);
  const thread = (token: string) =>
    apiAs<CommentView[]>(token, 'GET', `/api/v1/posts/${post.id}/comments?sort=OLDEST`);
  await signIn(page, owner);
  await page.goto(`/p/${post.id}`);
  const main = page.getByRole('main');
  const row = main.getByRole('article').filter({ hasText: text });
  const like = row.getByRole('button', { name: 'Like this comment', exact: true });
  let writes = 0;
  await page.route(`**/p/${post.id}`, async (route) => {
    if (
      route.request().method() !== 'POST' ||
      !route.request().postData()?.includes(comment.id) ||
      !route.request().postData()?.includes('LIKE') ||
      writes > 0
    ) {
      await route.continue();
      return;
    }
    writes++;
    const response = await route.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await route.abort('failed');
  });
  await like.click();
  await expect(row.getByRole('alert')).toContainText('We couldn’t confirm this comment change.');
  await expect(like).toBeDisabled();
  await expect(like).toHaveAttribute('aria-pressed', 'false');
  expect(await state()).toMatchObject({ total: 1, ownReaction: 'LIKE', breakdown: { LIKE: 1 } });
  expect(writes).toBe(1);
  const reviewPromise = context.waitForEvent('page');
  await row
    .getByRole('link', { name: 'Review the thread (opens in a new tab)', exact: true })
    .click();
  const review = await reviewPromise;
  await expect(
    review
      .getByRole('article')
      .filter({ hasText: text })
      .getByRole('button', { name: 'Remove your reaction' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await review.close();
  await page.reload();
  const remove = row.getByRole('button', { name: 'Remove your reaction', exact: true });
  await remove.click();
  await expect(row.getByRole('button', { name: 'Like this comment', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  expect(await state()).toMatchObject({ total: 0, breakdown: {} });
  expect((await state()).ownReaction ?? null).toBeNull();
  await row.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect
    .poll(async () => (await thread(readerToken)).some(({ id }) => id === comment.id))
    .toBe(false);
  const ownHidden = (await thread(commenterToken)).find(({ id }) => id === comment.id);
  expect(ownHidden).toMatchObject({
    id: comment.id,
    body: text,
    state: 'PUBLISHED',
    isOwn: true,
    pendingReview: false,
  });
  expect(writes).toBe(1);
  const commenterContext = await browser.newContext();
  try {
    const commenterPage = await commenterContext.newPage();
    await signIn(commenterPage, commenter);
    await commenterPage.goto(`/p/${post.id}`);
    const ownRow = commenterPage
      .getByRole('main')
      .getByRole('article')
      .filter({ hasText: ownDelete });
    await ownRow.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect
      .poll(async () => (await thread(readerToken)).some(({ id }) => id === second.id))
      .toBe(false);
    await expect(commenterPage.getByRole('main').getByText(ownDelete, { exact: true })).toHaveCount(
      0,
    );
  } finally {
    await commenterContext.close();
  }
});
