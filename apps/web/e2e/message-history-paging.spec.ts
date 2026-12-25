import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type Message = { id: string; body: string };
type HistoryPage = { items: Message[]; nextCursor: string | null; totalCount: null };

test('message history follows the actual signed link without skipping, duplicating, or restarting', async ({
  page,
}) => {
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(API_URL).hostname),
    'Uses only disposable local API accounts',
  );
  test.slow();
  const author = await createVerifiedAccount('histauthor');
  const friend = await createVerifiedAccount('histfriend');
  await befriend(author, friend);
  const token = await tokenFor(author);
  const friendId = await userIdFor(await tokenFor(friend));
  const chat = await apiAs<{ id: string }>(token, 'POST', '/api/v1/conversations/direct', {
    userId: friendId,
  });
  const prefix = 'History witness ' + chat.id;
  for (let i = 0; i < 31; i++) {
    await apiAs(token, 'POST', `/api/v1/conversations/${chat.id}/messages`, {
      body: prefix + ' / ' + i,
    });
  }
  const endpoint = `/api/v1/conversations/${chat.id}/messages/page?limit=30`;
  const first = await apiAs<HistoryPage>(token, 'GET', endpoint);
  expect(first.items).toHaveLength(30);
  expect(first.nextCursor).toBeTruthy();

  await signIn(page, author);
  await page.goto('/messages/' + chat.id);
  const main = page.getByRole('main');
  const newest = first.items[0]!.body;
  await expect(main.getByText(newest, { exact: true })).toBeVisible();
  const older = main.getByRole('link', { name: 'Older messages', exact: true });
  await expect(older).toBeVisible();
  const href = await older.getAttribute('href');
  expect(href).toBeTruthy();
  const target = new URL(href!, page.url());
  expect(target.pathname).toBe('/messages/' + chat.id);
  expect(target.origin).toBe(new URL(page.url()).origin);
  expect(target.searchParams.has('before')).toBe(false);
  const uiCursor = target.searchParams.get('cursor');
  expect(uiCursor).toMatch(/^[A-Za-z0-9_-]+$/);
  // Independently minted signed tokens can differ in issuance time. Verify the actual UI token
  // against the real API, not byte equality with the first direct read.
  const second = await apiAs<HistoryPage>(
    token,
    'GET',
    endpoint + '&cursor=' + encodeURIComponent(uiCursor!),
  );
  expect(second.items).toHaveLength(1);
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.items, ...second.items].map((row) => row.id)).size).toBe(31);
  const oldest = second.items[0]!.body;
  await expect(main.getByText(oldest, { exact: true })).toHaveCount(0);
  // The signed token can be reissued by a legitimate live refresh before the tap.
  // Observe the actual native document request, then independently prove its exact cursor and rows.
  const navigation = page.waitForRequest(
    (request) =>
      request.isNavigationRequest() &&
      new URL(request.url()).pathname === target.pathname &&
      new URL(request.url()).searchParams.has('cursor'),
  );
  await older.click();
  const actualRequest = await navigation;
  await expect(page).toHaveURL(actualRequest.url());
  const actualTarget = new URL(actualRequest.url());
  expect(actualTarget.origin).toBe(target.origin);
  expect(actualTarget.searchParams.has('before')).toBe(false);
  const actualCursor = actualTarget.searchParams.get('cursor');
  expect(actualCursor).toMatch(/^[A-Za-z0-9_-]+$/);
  const actualSecond = await apiAs<HistoryPage>(
    token,
    'GET',
    endpoint + '&cursor=' + encodeURIComponent(actualCursor!),
  );
  expect(actualSecond.items.map((row) => row.id)).toEqual(second.items.map((row) => row.id));
  expect(actualSecond.nextCursor).toBeNull();
  await expect(main.getByText(oldest, { exact: true })).toHaveCount(1);
  await expect(main.getByText(oldest, { exact: true })).toBeVisible();
  await expect(main.getByText(newest, { exact: true })).toHaveCount(0);
  await expect(main.getByRole('link', { name: 'Older messages', exact: true })).toHaveCount(0);
  await main.getByRole('link', { name: 'Back to latest messages', exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/messages/' + chat.id + '$'));
  await expect(main.getByText(newest, { exact: true })).toBeVisible();
  await expect(main.getByText(oldest, { exact: true })).toHaveCount(0);

  // Opaque invalid token is a visible recovery state, never a silent restart.
  await page.goto('/messages/' + chat.id + '?cursor=invalid_signed_cursor');
  await expect(main.getByRole('alert')).toContainText(
    'This message history link has expired or is not available.',
  );
  await expect(main.getByText(newest, { exact: true })).toHaveCount(0);
  await main.getByRole('link', { name: 'Back to latest messages', exact: true }).click();
  await expect(main.getByText(newest, { exact: true })).toBeVisible();
});
