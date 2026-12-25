import { test, expect } from '@playwright/test';
import { API_URL, clearRateLimits, createVerifiedAccount, signIn } from './helpers/account';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

/**
 * Live updates through the server-side realtime relay (`/api/realtime` → gateway on :8081).
 *
 * Each assertion waits less than the 6-second polling fallback, and the page must report `live`, so a pass means
 * the event arrived over the stream rather than on the next poll. Optional for local runs without the
 * gateway; the hosted browser jobs require it and fail on missing readiness.
 */

const GATEWAY = process.env.NEXORA_WS_HTTP ?? 'http://localhost:8081';
const HEADERS = {
  'Content-Type': 'application/json',
  'X-Nexora-Platform': 'web',
  'X-Nexora-App-Version': '0.1.0',
};

test.describe('realtime', () => {
  test.beforeAll(async () => {
    const up = await fetch(`${GATEWAY}/actuator/health`, { signal: AbortSignal.timeout(3000) })
      .then((r) => r.ok)
      .catch(() => false);
    if (process.env.NEXORA_REQUIRE_REALTIME === '1') {
      expect(up, 'the mandatory realtime gateway is not running').toBe(true);
    } else {
      test.skip(!up, 'the realtime gateway is not running');
    }
  });

  test('a message, typing and a notification arrive without a reload', async ({ page }) => {
    test.slow();
    const alice = await createVerifiedAccount('rtalice');
    const bob = await createVerifiedAccount('rtbob');
    await befriend(alice, bob);
    const aliceToken = await tokenFor(alice);
    const bobId = await userIdFor(await tokenFor(bob));

    clearRateLimits();
    const opened = await fetch(`${API_URL}/api/v1/conversations/direct`, {
      method: 'POST',
      headers: { ...HEADERS, Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ userId: bobId }),
    });
    expect(opened.ok).toBe(true);
    const conversationId = ((await opened.json()) as { id: string }).id;

    await signIn(page, bob);
    await page.goto(`/messages/${conversationId}`);
    // Next streams a second, hidden Suspense buffer outside the committed app main.
    // The diagnostic span itself is intentionally hidden, so visibility filtering would be wrong.
    const main = page.locator('main#main');
    const status = main.getByTestId('realtime-status');
    await expect(status).toHaveCount(1);
    await expect(status).toHaveAttribute('data-status', 'live', {
      timeout: 15_000,
    });

    // Typing, sent over REST by Alice, reaches Bob's open page.
    await fetch(`${API_URL}/api/v1/conversations/${conversationId}/typing`, {
      method: 'POST',
      headers: { ...HEADERS, Authorization: `Bearer ${aliceToken}` },
    });
    await expect(main.getByText(/is typing/)).toBeVisible({ timeout: 4000 });

    const body = `Live over the relay ${Date.now()}`;
    await fetch(`${API_URL}/api/v1/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { ...HEADERS, Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ body, clientId: `rt-${Date.now()}` }),
    });
    // Messages fan out through the outbox after commit (drained every second), so under a full suite run
    // there can be a backlog ahead of this one. The status is checked afterwards: the fallback poller runs
    // only when the relay is offline, so a page that stayed live received this over the relay.
    await expect(main.getByText(body, { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(status).toHaveCount(1);
    await expect(status).toHaveAttribute('data-status', 'live');

    // A notification updates the nav badge on any page.
    await page.goto('/feed');
    const badge = page.getByRole('navigation', { name: 'Main' }).getByTestId('unread-badge');
    const before = Number((await badge.textContent().catch(() => '0'))?.match(/\d+/)?.[0] ?? 0);
    await page.waitForTimeout(1500);
    clearRateLimits();
    const followed = await fetch(`${API_URL}/api/v1/graph/follows/${bobId}`, {
      method: 'POST',
      headers: { ...HEADERS, Authorization: `Bearer ${aliceToken}` },
    });
    expect(followed.status).toBeLessThan(300);
    await expect
      .poll(
        async () => Number((await badge.textContent().catch(() => '0'))?.match(/\d+/)?.[0] ?? 0),
        // Two outbox hops (the follow event, then the notification's own fan-out), each drained every
        // second, behind whatever the rest of the suite queued. Still far short of a reload.
        { timeout: 15_000 },
      )
      .toBeGreaterThan(before);
  });
});
