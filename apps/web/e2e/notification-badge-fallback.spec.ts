import { expect, test } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs, eventually } from './helpers/api';
import { tokenFor, userIdFor } from './helpers/graph';

test('one visible shell reconciles native unread count after another session reads notifications when relay is unavailable', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic notification accounts',
  );
  const owner = await createVerifiedAccount('badgeowner');
  const sender = await createVerifiedAccount('badgesender');
  const second = await createVerifiedAccount('badgesecond');
  const token = await tokenFor(owner);
  const ownerId = await userIdFor(token);
  for (const account of [sender, second]) {
    const from = await tokenFor(account);
    const receipt = await apiAs<{ requestId: string; state: string }>(
      from,
      'POST',
      `/api/v1/graph/friend-requests/${ownerId}`,
    );
    expect(receipt.state).toBe('PENDING');
  }
  await eventually(
    async () => {
      const rows = await apiAs<{ category: string; read: boolean }[]>(
        token,
        'GET',
        '/api/v1/notifications?limit=30&tab=REQUESTS',
      );
      return rows.filter((row) => row.category === 'FRIEND_REQUEST' && !row.read).length === 2;
    },
    { timeoutMs: 30_000 },
  );
  // Only this disposable browser loses its relay; the native database/read endpoints stay real.
  await page.route('**/api/realtime**', (route) => route.abort());
  await signIn(page, owner);
  await page.goto('/feed');
  const nav = page.getByRole('navigation', { name: 'Main' });
  const badge = nav.getByTestId('unread-badge');
  await expect(badge).toHaveAttribute('data-unread-state', 'confirmed');
  // The first browser sign-in has a device id; the direct fixture login has none. Its
  // independent security event is delivered asynchronously, even after read-all if we do
  // not wait here. Require that exact current synthetic system alert before marking the tray.
  const guard = await eventually(
    async () => {
      const rows = await apiAs<
        { category: string; targetType?: string; actorId?: string; read: boolean }[]
      >(token, 'GET', '/api/v1/notifications?limit=30&tab=SECURITY');
      const alerts = rows.filter(
        (row) =>
          row.category === 'SECURITY_ALERT' &&
          row.targetType === 'SECURITY_EVENT' &&
          row.actorId == null &&
          !row.read,
      );
      return alerts.length === 1;
    },
    { timeoutMs: 30_000 },
  );
  expect(guard).toBe(true);
  const original = Number(await badge.locator('span[aria-hidden=true]').textContent());
  expect(original).toBeGreaterThanOrEqual(2);
  const marked = await apiAs<{ marked: number }>(token, 'POST', '/api/v1/notifications/read-all');
  expect(marked.marked).toBeGreaterThanOrEqual(2);
  expect(await badge.isVisible()).toBe(true); // no browser reload or synthetic state patch
  const before = (
    await apiAs<{ unread: number }>(token, 'GET', '/api/v1/notifications/unread-count')
  ).unread;
  expect(before).toBeLessThan(original);
  expect(before).toBe(0);
  // Native read-only poll from the single shell, not an RSC navigation or injected response.
  const response = await page.waitForResponse(
    (res) => {
      const url = new URL(res.url());
      return (
        url.pathname === '/api/notifications/unread-count' &&
        res.request().method() === 'GET' &&
        res.status() === 200
      );
    },
    { timeout: 45_000 },
  );
  const current = (await response.json()) as { viewerId: string; unread: number };
  expect(current).toEqual({ viewerId: ownerId, unread: before });
  expect(page.url()).toMatch(/\/feed$/);
  if (current.unread === 0) {
    await expect(badge).toHaveCount(0);
    await expect(nav.locator('[data-unread-state="unavailable"]')).toHaveCount(0);
  } else {
    await expect(badge).toHaveAttribute('data-unread-state', 'confirmed');
    await expect(badge.locator('span[aria-hidden=true]')).toHaveText(String(current.unread));
  }
});
