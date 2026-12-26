import { expect, test, type Locator } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

async function report(dialog: Locator, messageContext = false) {
  await expect(dialog).toBeVisible();
  if (messageContext)
    await expect(
      dialog.getByText(
        'Reporting a message shares the relevant nearby conversation context with authorized reviewers so they can assess the report.',
        { exact: true },
      ),
    ).toBeVisible();
  await dialog.getByLabel('Reason').selectOption('SPAM');
  await dialog.getByRole('button', { name: 'Send report', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Thanks — we have it' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
}

test('visible non-own comments, messages and live stories use their real distinct privacy-gated report targets', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Disposable synthetic moderation reports only',
  );
  test.slow();
  const reporter = await createVerifiedAccount('e2ereportkinds');
  const author = await createVerifiedAccount('e2ereportauthor');
  await befriend(reporter, author);
  const token = await tokenFor(reporter),
    authorToken = await tokenFor(author);
  const reporterId = await userIdFor(token);
  const post = await apiAs<{ id: string }>(token, 'POST', '/api/v1/posts', {
    body: 'Synthetic reporter post',
    audience: 'PUBLIC',
  });
  await apiAs(authorToken, 'POST', `/api/v1/posts/${post.id}/comments`, {
    body: 'A synthetic other comment',
  });
  await apiAs(token, 'POST', `/api/v1/posts/${post.id}/comments`, {
    body: 'A synthetic own comment',
  });
  const chat = await apiAs<{ id: string }>(authorToken, 'POST', '/api/v1/conversations/direct', {
    userId: reporterId,
  });
  await apiAs(authorToken, 'POST', `/api/v1/conversations/${chat.id}/messages`, {
    body: 'A synthetic other message',
  });
  await apiAs(token, 'POST', `/api/v1/conversations/${chat.id}/messages`, {
    body: 'A synthetic own message',
  });
  const story = await apiAs<{ id: string; authorId: string }>(
    authorToken,
    'POST',
    '/api/v1/stories',
    { kind: 'TEXT', textBody: 'A synthetic other story', audience: 'PUBLIC' },
  );
  const ownStory = await apiAs<{ id: string; authorId: string }>(token, 'POST', '/api/v1/stories', {
    kind: 'TEXT',
    textBody: 'A synthetic own story',
    audience: 'PUBLIC',
  });

  await signIn(page, reporter);
  const main = page.getByRole('main');
  await page.goto(`/p/${post.id}`);
  const otherComment = main.getByRole('article').filter({ hasText: 'A synthetic other comment' });
  const ownComment = main.getByRole('article').filter({ hasText: 'A synthetic own comment' });
  // Scope to the actual visible comment article, not the containing post.
  const commentButton = otherComment.getByRole('button', {
    name: 'Report this comment',
    exact: true,
  });
  await expect(commentButton).toHaveCount(1);
  await expect(
    ownComment.getByRole('button', { name: 'Report this comment', exact: true }),
  ).toHaveCount(0);
  await commentButton.click();
  await report(main.getByRole('dialog'));

  await page.goto(`/messages/${chat.id}`);
  const message = main.getByRole('listitem').filter({ hasText: 'A synthetic other message' });
  const ownMessage = main.getByRole('listitem').filter({ hasText: 'A synthetic own message' });
  await ownMessage.getByRole('button', { name: 'Message options', exact: true }).click();
  await expect(
    ownMessage.getByRole('button', { name: 'Report this message', exact: true }),
  ).toHaveCount(0);
  await message.getByRole('button', { name: 'Message options', exact: true }).click();
  await message.getByRole('button', { name: 'Report this message', exact: true }).click();
  await report(main.getByRole('dialog'), true);

  await page.goto(`/stories/${story.authorId}`);
  await expect(main.getByText('A synthetic other story', { exact: true })).toBeVisible();
  await main.getByRole('button', { name: 'Report this story', exact: true }).click();
  await report(main.getByRole('dialog'));
  await page.goto(`/stories/${ownStory.authorId}`);
  await expect(main.getByText('A synthetic own story', { exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Report this story', exact: true })).toHaveCount(0);

  const history = await apiAs<{ targetType: string; reason: string; status: string }[]>(
    token,
    'GET',
    '/api/v1/reports?limit=50',
  );
  expect(history).toHaveLength(3);
  expect(history.map(({ targetType }) => targetType).sort()).toEqual([
    'COMMENT',
    'MESSAGE',
    'STORY',
  ]);
  expect(history.every(({ reason, status }) => reason === 'SPAM' && status === 'RECEIVED')).toBe(
    true,
  );
  await page.goto('/settings/reports');
  const entries = main.getByRole('listitem');
  await expect(entries).toHaveCount(3);
  for (const label of ['Comment', 'Message', 'Story'])
    await expect(entries.getByText(label, { exact: true })).toHaveCount(1);
  expect(await apiAs<unknown[]>(authorToken, 'GET', '/api/v1/reports?limit=50')).toEqual([]);
});
