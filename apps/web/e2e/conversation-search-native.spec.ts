import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type Chat = { id: string; title?: string; request?: { incoming: boolean; state: string } };
type Page = { items: Chat[]; nextCursor: string | null; totalCount: null };

test('native conversation search walks older matching titles with its exact q-bound cursor, not message text or incoming requests', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic conversations',
  );
  const owner = await createVerifiedAccount('convfindowner');
  const member = await createVerifiedAccount('convfindmember');
  const stranger = await createVerifiedAccount('convfindstranger');
  await befriend(owner, member);
  const token = await tokenFor(owner);
  const memberToken = await tokenFor(member);
  const strangerToken = await tokenFor(stranger);
  const memberId = await userIdFor(memberToken);
  const ownerId = await userIdFor(token);
  const query = 'Find-' + owner.handle;
  const ids: string[] = [];
  for (let i = 0; i < 21; i++) {
    const created = await apiAs<{ conversation: Chat; omittedMembers: number }>(
      token,
      'POST',
      '/api/v1/conversations/group',
      {
        title: query + ' ' + i,
        memberIds: [memberId],
      },
    );
    expect(created.omittedMembers).toBe(0);
    ids.push(created.conversation.id);
  }
  expect(new Set(ids).size).toBe(21);
  const unrelated = await apiAs<{ conversation: Chat }>(
    token,
    'POST',
    '/api/v1/conversations/group',
    {
      title: 'Unrelated synthetic chat',
      memberIds: [memberId],
    },
  );
  await apiAs(token, 'POST', `/api/v1/conversations/${unrelated.conversation.id}/messages`, {
    kind: 'TEXT',
    body: query,
  });
  const incoming = await apiAs<Chat>(strangerToken, 'POST', '/api/v1/conversations/direct', {
    userId: ownerId,
  });
  await apiAs(strangerToken, 'POST', `/api/v1/conversations/${incoming.id}/messages`, {
    kind: 'TEXT',
    body: 'Synthetic incoming first contact',
  });
  const pending = await apiAs<Chat>(token, 'GET', `/api/v1/conversations/${incoming.id}`);
  expect(pending.request).toMatchObject({ incoming: true, state: 'PENDING' });
  const native = (q: string, cursor?: string) =>
    apiAs<Page>(
      token,
      'GET',
      `/api/v1/conversations/search?q=${encodeURIComponent(q)}&limit=20${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`,
    );
  const first = await native(query);
  expect(first.items).toHaveLength(20);
  expect(first.totalCount).toBeNull();
  expect(first.nextCursor).toBeTruthy();
  expect(first.items.every((row) => ids.includes(row.id))).toBe(true);
  expect(first.items.map((row) => row.id)).not.toContain(unrelated.conversation.id);
  expect((await native(stranger.handle)).items.map((row) => row.id)).not.toContain(incoming.id);
  expect((await native('@' + member.handle)).items.some((row) => ids.includes(row.id))).toBe(true);

  await signIn(page, owner);
  await page.goto('/messages');
  const main = page.locator('main#main');
  await expect(main.getByRole('link', { name: 'Search messages', exact: true })).toHaveAttribute(
    'href',
    '/messages/search',
  );
  await main.getByRole('link', { name: 'Search conversations', exact: true }).click();
  await expect(page).toHaveURL(/\/messages\/conversations$/);
  await main
    .getByRole('searchbox', { name: 'Search conversation names and participants' })
    .fill(query);
  await main.getByRole('button', { name: 'Search', exact: true }).click();
  const rows = main.locator('li[data-conversation-search-result]');
  const visibleIds = () =>
    rows.evaluateAll((elements) =>
      elements.map((el) => el.getAttribute('data-conversation-search-result')),
    );
  await expect.poll(visibleIds).toEqual(first.items.map((row) => row.id));
  const more = main.getByRole('link', { name: 'More results', exact: true });
  const href = await more.getAttribute('href');
  if (!href) throw Error('Expected native continuation');
  const nextUrl = new URL(href, page.url());
  expect(nextUrl.pathname).toBe('/messages/conversations');
  expect(nextUrl.searchParams.get('q')).toBe(query);
  const cursor = nextUrl.searchParams.get('cursor');
  if (!cursor) throw Error('Expected exact opaque cursor');
  const second = await native(query, cursor);
  expect(second.items).toHaveLength(1);
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.items, ...second.items].map((row) => row.id))).toEqual(new Set(ids));
  await more.click();
  await expect(page).toHaveURL(nextUrl.href);
  await expect.poll(visibleIds).toEqual(second.items.map((row) => row.id));
  await expect(more).toHaveCount(0);
  const last = second.items[0]!;
  const result = rows.getByRole('link');
  await expect(result).toHaveAttribute('href', `/messages/${last.id}`);
  await result.click();
  await expect(page).toHaveURL(new RegExp(`/messages/${last.id}$`));
  await expect(main.getByRole('heading', { name: last.title, exact: true })).toBeVisible();
  // Query-bound continuation cannot be reused for another search. Never silently restart.
  await page.goto('/messages/conversations?q=changed&cursor=' + encodeURIComponent(cursor));
  await expect(main.getByRole('alert')).toContainText(
    'This conversation search page link has expired or is not available.',
  );
  await expect(rows).toHaveCount(0);
  await expect(more).toHaveCount(0);
  await expect(main.getByRole('link', { name: 'Start search again', exact: true })).toHaveAttribute(
    'href',
    '/messages/conversations?q=changed',
  );
  await page.goto('/messages/conversations?q=' + encodeURIComponent(stranger.handle));
  await expect(main.getByText('No conversations matched.', { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(0);
  const foreign = await fetch(
    `${API_URL}/api/v1/conversations/search?q=${encodeURIComponent(query)}&cursor=${encodeURIComponent(cursor)}&limit=20`,
    {
      headers: {
        Authorization: `Bearer ${strangerToken}`,
        'X-Nexora-Platform': 'web',
        'X-Nexora-App-Version': '0.1.0',
      },
    },
  );
  expect(foreign.status).toBe(400);
  expect(((await foreign.json()) as { error?: { code?: string } }).error?.code).toBe(
    'INVALID_CURSOR',
  );
});
