import { test, expect } from '@playwright/test';
import { createVerifiedAccount, signIn } from './helpers/account';
import { tokenFor } from './helpers/graph';
import { apiAs } from './helpers/api';

type Message = {
  id: string;
  senderId: string;
  storyId?: string;
  body?: string;
  kind: string;
  clientId?: string;
};

test('story reactions switch and remove with actual receipts while a reply draft stays intact', async ({
  page,
}) => {
  const author = await createVerifiedAccount('e2estorreacta');
  const reader = await createVerifiedAccount('e2estorreactb');
  const authorToken = await tokenFor(author);
  const token = await tokenFor(reader);
  const me = await apiAs<{ userId: string }>(token, 'GET', '/api/v1/users/me');
  const story = await apiAs<{ id: string; authorId: string }>(
    authorToken,
    'POST',
    '/api/v1/stories',
    {
      kind: 'TEXT',
      textBody: 'A synthetic story',
      audience: 'PUBLIC',
    },
  );
  const types = await apiAs<{ key: string }[]>(null, 'GET', '/api/v1/meta/reaction-types');
  await signIn(page, reader);
  await page.goto(`/stories/${story.authorId}`);
  const main = page.locator('main');
  const group = main.getByRole('group', { name: 'React to this story' });
  const buttons = group.getByRole('button');
  await expect(buttons).toHaveCount(types.length);
  const draft = `Reply to this story ${Date.now()}`;
  const reply = main.getByPlaceholder('Send a message');
  await reply.fill(draft);
  const state = () =>
    apiAs<{ total: number; ownReaction?: string; breakdown: Record<string, number> }>(
      token,
      'GET',
      `/api/v1/reactions/STORY/${story.id}`,
    );

  await buttons.nth(0).click();
  await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'true');
  expect(await state()).toMatchObject({ total: 1, ownReaction: types[0]!.key });
  await expect(reply).toHaveValue(draft);
  await buttons.nth(1).click();
  await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'false');
  expect(await state()).toMatchObject({ total: 1, ownReaction: types[1]!.key });
  await expect(reply).toHaveValue(draft);
  await buttons.nth(1).click();
  await expect(buttons.nth(1)).toHaveAttribute('aria-pressed', 'false');
  const removed = await state();
  expect(removed.total).toBe(0);
  expect(removed.ownReaction ?? null).toBeNull();
  await expect(reply).toHaveValue(draft);

  await main.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(main.getByText('Reply sent.', { exact: false })).toBeVisible();
  const link = main.getByRole('link', { name: 'View in chat' });
  await expect(link).toBeVisible();
  const href = await link.getAttribute('href');
  expect(href).toMatch(/^\/messages\/[0-9a-f-]{36}$/);
  const conversation = href!.split('/').at(-1);
  const history = await apiAs<{ items: Message[] }>(
    token,
    'GET',
    `/api/v1/conversations/${conversation}/messages/page`,
  );
  const matching = history.items.filter((m) => m.body === draft);
  expect(matching).toHaveLength(1);
  expect(matching[0]).toMatchObject({
    senderId: me.userId,
    storyId: story.id,
    kind: 'STORY_REPLY',
    body: draft,
  });
  expect(matching[0]?.clientId).toMatch(/^[0-9a-f-]{36}$/);
  await expect(reply).toHaveValue('');
});

test('a story reply committed before a lost response keeps the draft and prevents blind resend', async ({
  page,
}) => {
  const author = await createVerifiedAccount('e2estorreplya');
  const reader = await createVerifiedAccount('e2estorreplyb');
  const authorToken = await tokenFor(author);
  const token = await tokenFor(reader);
  const story = await apiAs<{ id: string; authorId: string }>(
    authorToken,
    'POST',
    '/api/v1/stories',
    {
      kind: 'TEXT',
      textBody: 'A synthetic story for reply',
      audience: 'PUBLIC',
    },
  );
  await signIn(page, reader);
  await page.goto(`/stories/${story.authorId}`);
  const main = page.locator('main');
  const reply = main.getByPlaceholder('Send a message');
  const draft = `Retain this reply ${Date.now()}`;
  await reply.fill(draft);
  let writes = 0;
  await page.route(`**/stories/${story.authorId}`, async (route) => {
    if (route.request().method() !== 'POST' || !route.request().postData()?.includes(draft)) {
      await route.continue();
      return;
    }
    writes += 1;
    const response = await route.fetch({ maxRedirects: 0 });
    expect(response.status()).toBe(200);
    await route.abort('failed');
  });
  const send = main.getByRole('button', { name: 'Send', exact: true });
  await send.click();
  await expect(main.getByRole('alert')).toContainText(
    'We couldn’t confirm whether your reply was sent.',
  );
  await expect(reply).toHaveValue(draft);
  await expect(send).toBeDisabled();
  await expect(
    main.getByRole('link', { name: 'Check Messages (opens in a new tab)' }),
  ).toHaveAttribute('href', '/messages');
  expect(writes).toBe(1);
  const inbox = await apiAs<{ items: { id: string }[] }>(
    token,
    'GET',
    '/api/v1/conversations/page',
  );
  expect(inbox.items).toHaveLength(1);
  const history = await apiAs<{ items: Message[] }>(
    token,
    'GET',
    `/api/v1/conversations/${inbox.items[0]!.id}/messages/page`,
  );
  expect(history.items.filter((m) => m.body === draft && m.storyId === story.id)).toHaveLength(1);
  await expect(
    main.getByRole('group', { name: 'React to this story' }).getByRole('button').first(),
  ).toBeEnabled();
});
