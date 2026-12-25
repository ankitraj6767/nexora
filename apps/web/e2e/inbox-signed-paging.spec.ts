import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type Conversation = { id: string; title: string; lastMessageAt?: string | null };
type InboxPage = { items: Conversation[]; nextCursor: string | null; totalCount: null };

test('signed inbox walks empty conversations and returns to the exact older inbox position', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses only disposable local API accounts',
  );
  test.slow();
  const owner = await createVerifiedAccount('inboxpageowner');
  const member = await createVerifiedAccount('inboxpagemember');
  await befriend(owner, member);
  const token = await tokenFor(owner);
  const memberId = await userIdFor(await tokenFor(member));
  const createdIds: string[] = [];
  // A newly created group has no messages and therefore no lastMessageAt. The server's
  // authorized creation/join activity is the only legitimate paging key for this fixture.
  for (let i = 0; i < 21; i++) {
    const title = 'Inbox empty group ' + i + ' ' + owner.handle;
    const result = await apiAs<{ conversation: Conversation }>(
      token,
      'POST',
      '/api/v1/conversations/group',
      { title, memberIds: [memberId] },
    );
    createdIds.push(result.conversation.id);
  }
  expect(new Set(createdIds).size).toBe(21);
  const endpoint = '/api/v1/conversations/page?limit=20';
  const first = await apiAs<InboxPage>(token, 'GET', endpoint);
  expect(first.items).toHaveLength(20);
  expect(
    first.items.every((row) => row.lastMessageAt === null || row.lastMessageAt === undefined),
  ).toBe(true);
  expect(first.nextCursor).toBeTruthy();

  await signIn(page, owner);
  await page.goto('/messages');
  const main = page.locator('main#main');
  const older = main.getByRole('link', { name: 'Older conversations', exact: true });
  const firstTitles = first.items.map((row) => row.title);
  for (const title of firstTitles)
    await expect(main.getByRole('link', { name: title, exact: true })).toBeVisible();
  await expect(older).toBeVisible();
  const href = await older.getAttribute('href');
  expect(href).toMatch(/^\/messages\?cursor=[A-Za-z0-9_-]+$/);
  const target = new URL(href!, page.url());
  const cursor = target.searchParams.get('cursor')!;
  const second = await apiAs<InboxPage>(
    token,
    'GET',
    endpoint + '&cursor=' + encodeURIComponent(cursor),
  );
  expect(second.items).toHaveLength(1);
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.items, ...second.items].map((row) => row.id))).toEqual(
    new Set(createdIds),
  );
  const oldest = second.items[0]!;
  expect(oldest.lastMessageAt ?? null).toBeNull();
  await expect(main.getByRole('link', { name: oldest.title, exact: true })).toHaveCount(0);
  await older.click();
  await expect(page).toHaveURL(target.href);
  const open = main.getByRole('link', { name: oldest.title, exact: true });
  await expect(open).toBeVisible();
  await expect(older).toHaveCount(0);
  for (const title of firstTitles)
    await expect(main.getByRole('link', { name: title, exact: true })).toHaveCount(0);
  const chatHref = await open.getAttribute('href');
  const chatUrl = new URL(chatHref!, page.url());
  expect(chatUrl.pathname).toBe('/messages/' + oldest.id);
  expect(chatUrl.searchParams.get('inboxCursor')).toBe(cursor);
  expect(chatUrl.searchParams.has('cursor')).toBe(false);
  await open.click();
  await expect(page).toHaveURL(chatUrl.href);
  await expect(main.getByRole('heading', { name: oldest.title, exact: true })).toBeVisible();
  await expect(main.getByText('No messages yet.', { exact: true })).toBeVisible();
  const back = main.getByRole('link', { name: 'Back to messages', exact: true });
  await expect(back).toBeVisible();
  expect(new URL((await back.getAttribute('href'))!, page.url()).href).toBe(target.href);
  await back.click();
  await expect(page).toHaveURL(target.href);
  await expect(open).toBeVisible();

  await page.goto('/messages?cursor=invalid_signed_cursor');
  await expect(main.getByRole('alert')).toContainText(
    'This inbox page link has expired or is not available.',
  );
  await expect(open).toHaveCount(0);
  await expect(main.getByRole('link', { name: 'Message requests', exact: true })).toBeVisible();
  await main.getByRole('link', { name: 'Back to the top', exact: true }).click();
  await expect(page).toHaveURL(/\/messages$/);
  await expect(main.getByRole('link', { name: firstTitles[0]!, exact: true })).toBeVisible();
});
