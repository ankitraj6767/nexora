import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import {
  videoAttachmentConfig,
  validVideoSelection,
  exactVideoTicket,
  exactVideoMedia,
  exactSentVideo,
} from './message-video-receipt';
import {
  beginVideoUpload,
  completeVideoUpload,
  readVideoStatus,
  sendVideoMessage,
  checkSentVideo,
} from '@/app/(app)/messages/[conversationId]/video-actions';
import type { DocumentScope, DocumentAsset, DocumentAttempt } from './message-document-receipt';
import type {
  ConversationView,
  MediaView,
  MediaRendition,
  MessageView,
  UploadTicket,
} from './types';
vi.mock('@/lib/api', async (real) => ({
  ...(await real<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const viewer = '11111111-1111-4111-8111-111111111111',
  conversationId = '22222222-2222-4222-8222-222222222222',
  assetId = '33333333-3333-4333-8333-333333333333',
  clientId = '44444444-4444-4444-8444-444444444444',
  other = '55555555-5555-4555-8555-555555555555',
  messageId = '66666666-6666-4666-8666-666666666666';
const scope: DocumentScope = { viewerId: viewer, conversationId },
  selection = { contentType: 'video/mp4', byteSize: 100000 },
  asset: DocumentAsset = { ...selection, assetId },
  attempt: DocumentAttempt = { ...asset, clientId };
const conversation = {
    id: conversationId,
    type: 'DIRECT',
    ownRole: 'MEMBER',
    readOnly: false,
  } as ConversationView,
  enabled = { capabilities: { videoUpload: true } };
const expiresAt = new Date(Date.now() + 60000).toISOString(),
  base = `https://api.example.invalid/api/v1/media/${assetId}/hls/`;
const ticket: UploadTicket = {
  assetId,
  ticketId: other,
  url: 'https://storage.example.invalid/put',
  method: 'PUT',
  headers: { 'Content-Type': 'video/mp4', 'Content-Length': '100000' },
  expiresAt,
};
const poster: MediaRendition = {
  variant: 'POSTER',
  contentType: 'image/jpeg',
  url: 'https://storage.example.invalid/poster',
  expiresAt,
  width: 640,
  height: 360,
  byteSize: 1000,
};
const rung: MediaRendition = {
  variant: 'HLS_360',
  contentType: 'application/vnd.apple.mpegurl',
  url: base + '360.m3u8?exp=synthetic&sig=synthetic',
  expiresAt,
  width: 640,
  height: 360,
  byteSize: 2000,
};
const master = {
  variant: 'HLS',
  contentType: 'application/vnd.apple.mpegurl',
  url: base + 'master.m3u8?exp=synthetic&sig=synthetic',
  expiresAt,
  width: 640,
  height: 360,
} as MediaRendition;
const pending: MediaView = {
  id: assetId,
  kind: 'VIDEO',
  contentType: 'video/mp4',
  status: 'PENDING',
  renditions: [],
};
const ready: MediaView = {
  ...pending,
  status: 'READY',
  width: 640,
  height: 360,
  durationMs: 1000,
  renditions: [poster, rung, master],
};
const message = {
  id: messageId,
  conversationId,
  senderId: viewer,
  clientId,
  kind: 'VIDEO',
  media: [ready],
  editedFlag: false,
  deletedForEveryone: false,
  pendingReview: false,
} as MessageView;
const unknown = { ok: false, unconfirmed: true },
  strict = { expectedStatus: 200, rejectRedirect: true, noRetry: true, cache: 'no-store' };
function reads(current = conversation) {
  vi.mocked(api).mockResolvedValueOnce({ userId: viewer }).mockResolvedValueOnce(current);
}
beforeEach(() => vi.resetAllMocks());
it('exact true capability only and actual known video type size bounds', () => {
  for (const value of [false, undefined, 1, 'true', null, {}])
    expect(videoAttachmentConfig(value)).toBeNull();
  expect(videoAttachmentConfig(true)?.allowedTypes).toEqual([
    'video/mp4',
    'video/quicktime',
    'video/webm',
  ]);
  expect(validVideoSelection(selection)).toBe(true);
  expect(validVideoSelection({ ...selection, contentType: 'text/plain' })).toBe(false);
  expect(validVideoSelection({ ...selection, byteSize: 513 * 1024 * 1024 })).toBe(false);
  expect(exactVideoTicket(ticket, selection, false)).toEqual(ticket);
});
it('READY exact native video poster/HLS master/actual ladder, no false original byte count requirement', () => {
  expect(exactVideoMedia(pending, asset, false)).toBe('PENDING');
  expect(exactVideoMedia(ready, asset, false)).toBe('READY');
  expect(rung.byteSize).not.toBe(asset.byteSize);
  for (const raw of [
    { ...ready, id: other },
    { ...ready, kind: 'DOCUMENT' },
    { ...ready, durationMs: 0 },
    { ...ready, renditions: [poster, master] },
    { ...ready, renditions: [poster, rung] },
    { ...ready, renditions: [poster, rung, { ...master, url: base + 'wrong.m3u8' }] },
    { ...ready, renditions: [poster, rung, { ...master, expiresAt: '2000-01-01T00:00:00Z' }] },
    { ...ready, renditions: [poster, rung, { ...master, contentType: 'text/plain' }] },
    { ...ready, renditions: [poster, rung, master, master] },
  ])
    expect(exactVideoMedia(raw, asset, false)).toBeNull();
  expect(exactSentVideo(message, scope, attempt, false)).toBe(true);
  expect(exactSentVideo({ ...message, kind: 'IMAGE' }, scope, attempt, false)).toBe(false);
  expect(exactSentVideo({ ...message, clientId: other }, scope, attempt, false)).toBe(false);
  expect(exactSentVideo({ ...message, media: [pending] }, scope, attempt, false)).toBe(false);
});
it('native fresh capability before ticket201, false/absent/failed config gives no POST', async () => {
  for (const config of [
    { capabilities: { videoUpload: false } },
    {},
    { capabilities: { videoUpload: 'true' } },
  ]) {
    vi.resetAllMocks();
    reads();
    vi.mocked(api).mockResolvedValueOnce(config);
    expect(await beginVideoUpload(scope, selection)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(3);
  }
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce(enabled).mockResolvedValueOnce(ticket);
  expect(await beginVideoUpload(scope, selection)).toEqual({ ok: true, ticket });
  expect(api).toHaveBeenLastCalledWith('/api/v1/media/tickets', {
    method: 'POST',
    body: selection,
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
});
it('native owned completion checks current capability on PENDING, READY only read', async () => {
  reads();
  vi.mocked(api)
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(enabled)
    .mockResolvedValueOnce({ ...pending, status: 'UPLOADED' });
  expect(await completeVideoUpload(scope, asset)).toEqual({ ok: true, status: 'UPLOADED' });
  expect(api).toHaveBeenLastCalledWith(`/api/v1/media/${assetId}/complete`, {
    method: 'POST',
    ...strict,
  });
  vi.resetAllMocks();
  reads();
  vi.mocked(api)
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ capabilities: { videoUpload: false } });
  expect(await completeVideoUpload(scope, asset)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce(ready);
  expect(await readVideoStatus(scope, asset)).toEqual({ ok: true, status: 'READY' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('native exact own standalone VIDEO201 and no delivery disclosure, capability false no send', async () => {
  reads();
  vi.mocked(api)
    .mockResolvedValueOnce(enabled)
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ message, delivered: false, requestId: other });
  expect(await sendVideoMessage(scope, attempt)).toEqual({ ok: true });
  expect(api).toHaveBeenLastCalledWith(`/api/v1/conversations/${conversationId}/messages`, {
    method: 'POST',
    body: { mediaAssetIds: [assetId], clientId },
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce({ capabilities: { videoUpload: false } });
  expect(await sendVideoMessage(scope, attempt)).toEqual({ ok: false });
  expect(api).toHaveBeenCalledTimes(3);
});
it('lost exact video receipt freezes same key; read-only review still allowed when capability later disabled', async () => {
  reads();
  vi.mocked(api)
    .mockResolvedValueOnce(enabled)
    .mockResolvedValueOnce(ready)
    .mockRejectedValueOnce(new Error('lost'));
  expect(await sendVideoMessage(scope, attempt)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(5);
  vi.resetAllMocks();
  reads({ ...conversation, readOnly: true });
  vi.mocked(api).mockResolvedValueOnce([message]);
  expect(await checkSentVideo(scope, attempt)).toEqual({ ok: true });
  expect(api).toHaveBeenLastCalledWith(
    `/api/v1/conversations/${conversationId}/messages?limit=50`,
    strict,
  );
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce([]);
  expect(await checkSentVideo(scope, attempt)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
