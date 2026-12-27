import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs, eventually } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

type Notice = { id: string; category: string; read: boolean };
test('explicit whole-tray mark-all from Requests confirms native read across categories exactly once', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback notification accounts',
  );
  const owner = await createVerifiedAccount('markallowner');
  const requester = await createVerifiedAccount('markallfriend');
  const follower = await createVerifiedAccount('markallfollow');
  const token = await tokenFor(owner);
  const ownerId = await userIdFor(token);
  await apiAs(await tokenFor(requester), 'POST', `/api/v1/graph/friend-requests/${ownerId}`);
  await apiAs(await tokenFor(follower), 'POST', `/api/v1/graph/follows/${ownerId}`);
  const rows = () => apiAs<Notice[]>(token, 'GET', '/api/v1/notifications?limit=30');
  const original = await eventually(
    async () => {
      const list = await rows();
      const friend = list.find((row) => row.category === 'FRIEND_REQUEST' && !row.read);
      const follow = list.find((row) => row.category === 'FOLLOW' && !row.read);
      return friend && follow ? { friend, follow } : undefined;
    },
    { timeoutMs: 30_000 },
  );
  await signIn(page, owner);
  await page.goto('/notifications?tab=requests');
  const main = page.locator('main#main');
  const friend = main.locator(`li[data-track-id="${original.friend.id}"]`);
  await expect(friend).toBeVisible();
  await expect(main.locator(`li[data-track-id="${original.follow.id}"]`)).toHaveCount(0);
  const button = main.getByRole('button', { name: 'Mark all notifications as read', exact: true });
  await expect(button).toBeEnabled();
  let writes = 0;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (
      request.method() === 'POST' &&
      url.pathname === '/notifications' &&
      url.searchParams.get('tab') === 'requests'
    )
      writes++;
  });
  const fresh = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      response.status() === 200 &&
      new URL(response.url()).pathname === '/notifications' &&
      new URL(response.url()).searchParams.get('tab') === 'requests',
  );
  await button.click();
  await fresh;
  await expect(page).toHaveURL(/\/notifications\?tab=requests$/);
  await expect(friend).toBeVisible();
  await expect(friend.getByRole('button', { name: 'Mark as read', exact: true })).toHaveCount(0);
  const persisted = await rows();
  expect(persisted.find((row) => row.id === original.friend.id)?.read).toBe(true);
  expect(persisted.find((row) => row.id === original.follow.id)?.read).toBe(true);
  expect(writes).toBe(1);
});
