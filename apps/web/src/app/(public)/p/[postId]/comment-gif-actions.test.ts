import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { getCommentGifConfig } from '@/lib/meta';
import {
  commentGifCapabilities,
  startCommentGif,
  finishCommentGif,
  importCommentGif,
  readCommentGif,
} from './comment-gif-actions';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const postId = '11111111-1111-4111-8111-111111111111';
const viewer = '22222222-2222-4222-8222-222222222222';
const assetId = '33333333-3333-4333-8333-333333333333';
const owner = { userId: viewer };
const config = { capabilities: { gifComments: true, gifSearch: true }, gifProvider: 'giphy' };
const ticket = {
  assetId,
  url: 'https://media.example.invalid/synthetic',
  method: 'PUT',
  headers: { 'content-type': 'image/gif' },
  expiresAt: '2027-01-01T00:00:00Z',
};
const media = { id: assetId, kind: 'GIF', status: 'PROCESSING' };
beforeEach(() => vi.resetAllMocks());
it.each([
  null,
  {},
  { capabilities: { gifComments: 'true' } },
  { capabilities: { gifSearch: true } },
  { capabilities: { gifComments: false } },
])('render capability closed on missing, malformed, disabled value %j', async (value) => {
  vi.mocked(api).mockResolvedValueOnce(value);
  expect(await getCommentGifConfig()).toBeNull();
});
it('fresh positive render capability and separate search configuration', async () => {
  vi.mocked(api).mockResolvedValueOnce({ capabilities: { gifComments: true } });
  expect(await getCommentGifConfig()).toEqual({ searchEnabled: false, provider: null });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/meta/config', {
    anonymous: true,
    cache: 'no-store',
    expectedStatus: 200,
    rejectRedirect: true,
  });
});
it('owner change stops all ticket, finish, import and status media calls', async () => {
  vi.mocked(api).mockResolvedValue({ userId: assetId });
  expect(await startCommentGif(postId, viewer, 123)).toBeNull();
  expect(await finishCommentGif(postId, viewer, assetId)).toBeNull();
  expect(await importCommentGif(postId, viewer, 'fixture')).toBeNull();
  expect(await readCommentGif(postId, viewer, assetId)).toBeNull();
  expect(api).toHaveBeenCalledTimes(4);
});
it('native exact201 ticket and 200 complete never retry or embed provider URL', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce(ticket)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce(media);
  expect(await startCommentGif(postId, viewer, 123)).toEqual({
    assetId,
    url: ticket.url,
    headers: ticket.headers,
  });
  expect(api).toHaveBeenNthCalledWith(3, '/api/v1/media/tickets', {
    method: 'POST',
    body: { contentType: 'image/gif', byteSize: 123 },
    expectedStatus: 201,
    noRetry: true,
    rejectRedirect: true,
  });
  expect(await finishCommentGif(postId, viewer, assetId)).toEqual(media);
  expect(api).toHaveBeenNthCalledWith(6, `/api/v1/media/${assetId}/complete`, {
    method: 'POST',
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
  });
});
it('provider import requires explicit separate search availability, exact 201 asset and no replay', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce({ capabilities: { gifComments: true } });
  expect(await importCommentGif(postId, viewer, 'fixture')).toBeNull();
  expect(api).toHaveBeenCalledTimes(2);
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce(media);
  expect(await importCommentGif(postId, viewer, 'fixture')).toEqual(media);
  expect(api).toHaveBeenNthCalledWith(5, '/api/v1/media/gifs/import', {
    method: 'POST',
    body: { providerId: 'fixture' },
    expectedStatus: 201,
    noRetry: true,
    rejectRedirect: true,
  });
});
it('readiness is read-only and never guesses READY or retries a lost write', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(config)
    .mockResolvedValueOnce(media);
  expect(await readCommentGif(postId, viewer, assetId)).toEqual(media);
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/media/${assetId}`, {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
  });
  vi.mocked(api)
    .mockResolvedValueOnce(owner)
    .mockResolvedValueOnce(config)
    .mockRejectedValueOnce(new Error('lost'));
  expect(await finishCommentGif(postId, viewer, assetId)).toBeNull();
  expect(api).toHaveBeenCalledTimes(6);
});
it('exact positive capability omits unsupported provider and denied capability stays closed', async () => {
  vi.mocked(api).mockResolvedValueOnce(owner).mockResolvedValueOnce(config);
  expect(await commentGifCapabilities(postId, viewer)).toEqual({
    searchEnabled: true,
    provider: 'giphy',
  });
  vi.mocked(api).mockResolvedValueOnce(owner).mockRejectedValueOnce(new Error('unavailable'));
  expect(await commentGifCapabilities(postId, viewer)).toBeNull();
});
