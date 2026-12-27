import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  checkedDocumentConfig,
  documentSelectionAllowed,
  documentOriginal,
  exactDocumentConversation,
  exactDocumentMedia,
  exactDocumentTicket,
  exactSentDocument,
  type DocumentAsset,
  type DocumentAttempt,
  type DocumentScope,
} from './message-document-receipt';
import {
  beginDocumentUpload,
  completeDocumentUpload,
  readDocumentStatus,
  sendDocumentMessage,
  checkSentDocument,
} from '@/app/(app)/messages/[conversationId]/document-actions';
import type { ConversationView, MediaView, MessageView, UploadTicket } from './types';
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
  selection = { contentType: 'text/plain', byteSize: 17 },
  asset: DocumentAsset = { ...selection, assetId },
  attempt: DocumentAttempt = { ...asset, clientId };
const config = { allowedTypes: ['text/plain', 'application/pdf'], maxBytes: 1024 },
  meta = {
    attachments: { allowedDocumentTypes: config.allowedTypes, maxDocumentBytes: config.maxBytes },
  };
const conversation = {
  id: conversationId,
  type: 'DIRECT',
  ownRole: 'MEMBER',
  readOnly: false,
} as ConversationView;
const expiresAt = new Date(Date.now() + 60000).toISOString();
const ticket: UploadTicket = {
  assetId,
  ticketId: other,
  url: 'https://storage.example.invalid/put?signature=synthetic',
  method: 'PUT',
  headers: { 'Content-Type': 'text/plain', 'Content-Length': '17' },
  expiresAt,
};
const pending: MediaView = {
  id: assetId,
  kind: 'DOCUMENT',
  contentType: 'text/plain',
  status: 'PENDING',
  renditions: [],
};
const original = {
  variant: 'ORIGINAL',
  contentType: 'text/plain',
  byteSize: 17,
  url: 'https://storage.example.invalid/get?signature=synthetic',
  expiresAt,
  width: 0,
  height: 0,
};
const ready: MediaView = { ...pending, status: 'READY', renditions: [original] };
const message = {
  id: messageId,
  conversationId,
  senderId: viewer,
  clientId,
  kind: 'DOCUMENT',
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
it('intersects exact native configured size/MIME with actually supported document verifier types', () => {
  expect(checkedDocumentConfig(config)).toEqual(config);
  expect(
    checkedDocumentConfig({ ...config, allowedTypes: ['text/plain', 'application/zip'] }),
  ).toEqual({ allowedTypes: ['text/plain'], maxBytes: 1024 });
  for (const raw of [
    undefined,
    { ...config, maxBytes: 0 },
    { ...config, allowedTypes: ['image/png'] },
    { ...config, allowedTypes: ['text/plain', 'text/plain'] },
    { ...config, allowedTypes: ['application/zip'] },
  ])
    expect(checkedDocumentConfig(raw)).toBeNull();
  expect(documentSelectionAllowed(selection, config)).toBe(true);
  expect(documentSelectionAllowed({ ...selection, byteSize: 1025 }, config)).toBe(false);
  expect(documentSelectionAllowed({ ...selection, contentType: 'application/zip' }, config)).toBe(
    false,
  );
});
it('exact current native conversation member, preserves pending outgoing privacy and readonly review', () => {
  expect(exactDocumentConversation(conversation, scope, true)).toBe(true);
  expect(exactDocumentConversation({ ...conversation, id: other }, scope, true)).toBe(false);
  expect(exactDocumentConversation({ ...conversation, readOnly: true }, scope, true)).toBe(false);
  expect(exactDocumentConversation({ ...conversation, readOnly: true }, scope, false)).toBe(true);
  expect(
    exactDocumentConversation(
      { ...conversation, request: { requestId: other, state: 'PENDING', incoming: true } },
      scope,
      true,
    ),
  ).toBe(false);
  expect(
    exactDocumentConversation(
      { ...conversation, request: { requestId: other, state: 'PENDING', incoming: false } },
      scope,
      true,
    ),
  ).toBe(true);
});
it('exact ticket native201 pins selected MIME and byte length, expiry, method, credential-free HTTPS or explicit local', () => {
  expect(exactDocumentTicket(ticket, selection, false)).toEqual(ticket);
  for (const raw of [
    { ...ticket, method: 'GET' },
    { ...ticket, expiresAt: '2000-01-01T00:00:00Z' },
    { ...ticket, url: 'http://evil.example.invalid/put' },
    { ...ticket, url: 'https://user:pass@example.invalid/put' },
    { ...ticket, headers: { 'Content-Type': 'text/plain' } },
    { ...ticket, headers: { 'Content-Type': 'text/plain', 'Content-Length': '18' } },
    { ...ticket, headers: { 'Content-Type': 'application/pdf', 'Content-Length': '17' } },
  ])
    expect(exactDocumentTicket(raw, selection, false)).toBeNull();
  expect(
    exactDocumentTicket({ ...ticket, url: 'http://localhost:9000/fixture' }, selection, true),
  ).not.toBeNull();
  expect(
    exactDocumentTicket({ ...ticket, url: 'http://localhost:9000/fixture' }, selection, false),
  ).toBeNull();
});
it('native own scanned READY exact original bytes/mime, no fallback unsafe link or hidden attachment', () => {
  expect(exactDocumentMedia(pending, asset, false)).toBe('PENDING');
  expect(exactDocumentMedia(ready, asset, false)).toBe('READY');
  expect(documentOriginal(ready, false)?.url).toBe(ready.renditions?.[0]?.url);
  for (const raw of [
    { ...ready, id: other },
    { ...ready, status: 'READY', renditions: [] },
    { ...ready, kind: 'IMAGE' },
    { ...ready, contentType: 'application/pdf' },
    { ...ready, renditions: [{ ...original, variant: 'THUMB' }] },
    { ...ready, renditions: [{ ...original, byteSize: 18 }] },
    { ...ready, renditions: [{ ...original, url: 'javascript:alert(1)' }] },
  ])
    expect(exactDocumentMedia(raw, asset, false)).toBeNull();
  expect(exactSentDocument(message, scope, attempt, false)).toBe(true);
  for (const raw of [
    { ...message, kind: 'IMAGE' },
    { ...message, senderId: other },
    { ...message, clientId: other },
    { ...message, body: 'unrelated' },
    { ...message, media: [] },
    { ...message, media: [pending] },
  ] as MessageView[])
    expect(exactSentDocument(raw, scope, attempt, false)).toBe(false);
});
it('fresh config/current actor and conversation before exact native ticket201, no write on denied', async () => {
  reads();
  vi.mocked(api).mockResolvedValueOnce(meta).mockResolvedValueOnce(ticket);
  expect(await beginDocumentUpload(scope, selection)).toEqual({ ok: true, ticket });
  expect(api).toHaveBeenLastCalledWith('/api/v1/media/tickets', {
    method: 'POST',
    body: selection,
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(4);
  vi.resetAllMocks();
  reads({ ...conversation, readOnly: true });
  expect(await beginDocumentUpload(scope, selection)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(2);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce({
    ...meta,
    attachments: { ...meta.attachments, maxDocumentBytes: 1 },
  });
  expect(await beginDocumentUpload(scope, selection)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
});
it('native own PENDING completion exact200, already READY only read and no replay', async () => {
  reads();
  vi.mocked(api)
    .mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ ...pending, status: 'UPLOADED' });
  expect(await completeDocumentUpload(scope, asset)).toEqual({ ok: true, status: 'UPLOADED' });
  expect(api).toHaveBeenLastCalledWith(`/api/v1/media/${assetId}/complete`, {
    method: 'POST',
    ...strict,
  });
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce(ready);
  expect(await completeDocumentUpload(scope, asset)).toEqual({ ok: true, status: 'READY' });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce(ready);
  expect(await readDocumentStatus(scope, asset)).toEqual({ ok: true, status: 'READY' });
  expect(api).toHaveBeenCalledTimes(3);
});
it('exact standalone document native201 with immutable client key, no delivery/request disclosure', async () => {
  reads();
  vi.mocked(api)
    .mockResolvedValueOnce(meta)
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce({ message, delivered: false, requestId: other });
  expect(await sendDocumentMessage(scope, attempt)).toEqual({ ok: true });
  expect(api).toHaveBeenLastCalledWith(`/api/v1/conversations/${conversationId}/messages`, {
    method: 'POST',
    body: { mediaAssetIds: [assetId], clientId },
    expectedStatus: 201,
    rejectRedirect: true,
    noRetry: true,
  });
  expect(api).toHaveBeenCalledTimes(5);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce(meta).mockResolvedValueOnce(pending);
  expect(await sendDocumentMessage(scope, attempt)).toEqual({ ok: false });
  expect(api).toHaveBeenCalledTimes(4);
});
it('lost/mismatched receipt only bounded read-only exact key and media check; no replay', async () => {
  reads();
  vi.mocked(api)
    .mockResolvedValueOnce(meta)
    .mockResolvedValueOnce(ready)
    .mockRejectedValueOnce(new Error('lost'));
  expect(await sendDocumentMessage(scope, attempt)).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(5);
  vi.resetAllMocks();
  reads();
  vi.mocked(api).mockResolvedValueOnce([message]);
  expect(await checkSentDocument(scope, attempt)).toEqual({ ok: true });
  expect(api).toHaveBeenLastCalledWith(
    `/api/v1/conversations/${conversationId}/messages?limit=50`,
    strict,
  );
  expect(api).toHaveBeenCalledTimes(3);
  for (const history of [[], [message, message], [{ ...message, media: [pending] }]]) {
    vi.resetAllMocks();
    reads();
    vi.mocked(api).mockResolvedValueOnce(history);
    expect(await checkSentDocument(scope, attempt)).toEqual(unknown);
    expect(api).toHaveBeenCalledTimes(3);
  }
  vi.resetAllMocks();
  reads();
  vi.mocked(api)
    .mockResolvedValueOnce(meta)
    .mockResolvedValueOnce(ready)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'denied'));
  expect(await sendDocumentMessage(scope, attempt)).toEqual(unknown);
});
