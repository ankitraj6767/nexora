import { expect, test, type Frame } from '@playwright/test';
import { API_URL, createVerifiedAccount, signIn } from './helpers/account';
import { apiAs } from './helpers/api';
import { befriend, tokenFor, userIdFor } from './helpers/graph';

type NativePresence = Record<string, { online: boolean; visible: boolean; lastSeen?: string }>;

test('current direct peer shows exact online and independent last active after reciprocal opt-out, never inferred offline', async ({
  page,
}) => {
  test.slow();
  const backend = new URL(API_URL);
  test.skip(
    Boolean(process.env.PLAYWRIGHT_BASE_URL) ||
      backend.protocol !== 'http:' ||
      !['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname),
    'Uses only disposable loopback synthetic presence and privacy settings',
  );
  const viewer = await createVerifiedAccount('presenceviewer');
  const peer = await createVerifiedAccount('presencepeer');
  await befriend(viewer, peer);
  const token = await tokenFor(viewer),
    peerToken = await tokenFor(peer);
  const viewerId = await userIdFor(token),
    peerId = await userIdFor(peerToken);
  const privacy = (actor: string, online: 'FRIENDS' | 'NO_ONE', lastActive: 'FRIENDS' | 'NO_ONE') =>
    apiAs(actor, 'PATCH', '/api/v1/privacy/settings', {
      changes: {
        'privacy.presence.show_online_status': online,
        'privacy.presence.show_last_active': lastActive,
      },
    });
  const heartbeat = () => apiAs(peerToken, 'POST', '/api/v1/presence/heartbeat');
  const read = () =>
    apiAs<NativePresence>(token, 'POST', '/api/v1/presence/query', { userIds: [peerId] });
  await privacy(token, 'FRIENDS', 'FRIENDS');
  await privacy(peerToken, 'FRIENDS', 'FRIENDS');
  const conversation = await apiAs<{ id: string; type: string }>(
    token,
    'POST',
    '/api/v1/conversations/direct',
    { userId: peerId },
  );
  expect(conversation.type).toBe('DIRECT');
  const path = '/messages/' + conversation.id;
  const scope = { owner: viewerId, conversationId: conversation.id, peerId };
  await signIn(page, viewer);
  const main = page.locator('main#main');
  const online = main.getByText('Online', { exact: true });
  const lastActive = main.getByText(/^Last active /);
  async function currentDocumentRead(navigate: () => Promise<unknown>) {
    let committed = false;
    const commit = (frame: Frame) => {
      if (frame === page.mainFrame() && new URL(frame.url()).pathname === path) committed = true;
    };
    page.on('framenavigated', commit);
    try {
      const reading = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          committed &&
          url.pathname === '/api/messages/presence' &&
          url.searchParams.get('owner') === viewerId &&
          url.searchParams.get('conversationId') === conversation.id &&
          url.searchParams.get('peerId') === peerId
        );
      });
      await navigate();
      return await reading;
    } finally {
      page.off('framenavigated', commit);
    }
  }
  await heartbeat();
  const initial = await read();
  expect(Object.keys(initial)).toEqual([peerId]);
  expect(initial[peerId]).toMatchObject({ online: true, visible: true });
  const first = await currentDocumentRead(() => page.goto(path));
  expect(first.status()).toBe(200);
  expect(await first.json()).toEqual({ scope, signal: { online: true } });
  await expect(online).toHaveCount(1);
  await expect(online).toBeVisible();

  // Own online NO_ONE is reciprocal, but it does not disable the subject's independently shared last active.
  await privacy(token, 'NO_ONE', 'FRIENDS');
  await heartbeat();
  const independent = await read();
  expect(independent[peerId]).toMatchObject({ online: false, visible: false });
  const seen = independent[peerId]?.lastSeen;
  expect(seen).toBeTruthy();
  const second = await currentDocumentRead(() => page.reload());
  expect(second.status()).toBe(200);
  expect(await second.json()).toEqual({ scope, signal: { lastSeen: seen } });
  await expect(lastActive).toHaveCount(1);
  await expect(lastActive).toBeVisible();
  await expect(lastActive).toHaveAttribute('datetime', seen ?? '');
  await expect(online).toHaveCount(0);

  // No authorized online or last-active field means no claim, even though this fixture actually heartbeats.
  await privacy(peerToken, 'FRIENDS', 'NO_ONE');
  await heartbeat();
  const hidden = await read();
  expect(hidden[peerId]).toMatchObject({ online: false, visible: false });
  expect(hidden[peerId]?.lastSeen ?? null).toBeNull();
  const third = await currentDocumentRead(() => page.reload());
  expect(third.status()).toBe(200);
  expect(await third.json()).toEqual({ scope, signal: null });
  await expect(lastActive).toHaveCount(0);
  await expect(online).toHaveCount(0);
  await expect(main.getByText('Offline', { exact: true })).toHaveCount(0);
});
