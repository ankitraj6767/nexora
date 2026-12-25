import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { requestUploadTicket, completeUpload, discardMedia } from './media-actions';
import { verifyCurrentStepUpScope } from './settings/security/step-up-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('./settings/security/step-up-actions', () => ({ verifyCurrentStepUpScope: vi.fn() }));
const scope = { userId: 'fixture-owner', binding: 'fixture-binding' };
const assetId = '0195cbb9-ec7a-7501-b234-2ed90fd4c210';
const ticketId = '0195cbb9-ec7a-7501-b234-2ed90fd4c211';
const ticket = {
  assetId,
  ticketId,
  method: 'PUT',
  url: 'https://fixture-storage.example.test/upload',
  headers: { 'Content-Type': 'image/png' },
  expiresAt: new Date(Date.now() + 600000).toISOString(),
};
const review = { ok: false, code: 'PROFILE_MEDIA_REVIEW' };
function json(value: unknown, headers = new Headers({ 'content-type': 'application/json' })) {
  return (_path: string, options?: Parameters<typeof api>[1]) => {
    options?.onHeaders?.(headers);
    return Promise.resolve(value as never);
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: true });
});
it('scope-checks an exact native created ticket without altering the signed values', async () => {
  vi.mocked(api).mockImplementationOnce(json(ticket));
  expect(await requestUploadTicket('image/png', 123, scope)).toEqual({
    ok: true,
    ticket: { assetId, method: ticket.method, url: ticket.url, headers: ticket.headers },
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/media/tickets',
    expect.objectContaining({
      method: 'POST',
      body: { contentType: 'image/png', byteSize: 123 },
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
  expect(verifyCurrentStepUpScope).toHaveBeenCalledExactlyOnceWith(scope.userId, scope.binding);
});
it('does not issue, finish or discard a scoped upload with a stale rendered owner', async () => {
  vi.mocked(verifyCurrentStepUpScope).mockResolvedValue({ ok: false });
  expect(await requestUploadTicket('image/png', 123, scope)).toEqual(review);
  expect(await completeUpload(assetId, scope)).toEqual(review);
  expect(await discardMedia(assetId, scope)).toEqual(review);
  expect(api).not.toHaveBeenCalled();
});
it.each([
  { ...ticket, assetId: 'malformed' },
  { ...ticket, method: 'GET' },
  { ...ticket, url: 'http://external.example.test/upload' },
  { ...ticket, expiresAt: '2020-01-01T00:00:00Z' },
  { ...ticket, headers: { 'Content-Type': 123 } },
])('refuses malformed or unsafe native tickets', async (value) => {
  vi.mocked(api).mockImplementationOnce(json(value));
  expect(await requestUploadTicket('image/png', 123, scope)).toEqual(review);
  expect(api).toHaveBeenCalledOnce();
});
it.each(['UPLOADED', 'PROCESSING', 'READY'])(
  'confirms exact own completed image %s',
  async (status) => {
    const media = { id: assetId, status, kind: 'IMAGE' };
    vi.mocked(api).mockImplementationOnce(json(media));
    expect(await completeUpload(assetId, scope)).toEqual({ ok: true, media });
  },
);
it.each([
  { id: ticketId, status: 'READY', kind: 'IMAGE' },
  { id: assetId, status: 'FAILED', kind: 'IMAGE' },
  { id: assetId, status: 'READY', kind: 'VIDEO' },
])('does not attach a different or failed completion', async (media) => {
  vi.mocked(api).mockImplementationOnce(json(media));
  expect(await completeUpload(assetId, scope)).toEqual(review);
});
it('requires exact no-content own scoped discard and no replay', async () => {
  vi.mocked(api).mockImplementationOnce(json(undefined, new Headers()));
  expect(await discardMedia(assetId, scope)).toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith(
    `/api/v1/media/${assetId}`,
    expect.objectContaining({
      method: 'DELETE',
      expectedStatus: 204,
      noRetry: true,
      rejectRedirect: true,
    }),
  );
});
it('keeps unscoped composer ticket and completion untouched', async () => {
  vi.mocked(api).mockResolvedValueOnce(ticket).mockResolvedValueOnce({ id: assetId });
  expect(await requestUploadTicket('image/png', 123)).toMatchObject({ ok: true });
  expect(await completeUpload(assetId)).toEqual({ ok: true, media: { id: assetId } });
  expect(verifyCurrentStepUpScope).not.toHaveBeenCalled();
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/media/tickets', {
    method: 'POST',
    body: { contentType: 'image/png', byteSize: 123 },
  });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/media/${assetId}/complete`, { method: 'POST' });
});
