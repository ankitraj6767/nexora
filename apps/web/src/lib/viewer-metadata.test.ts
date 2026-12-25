import { expect, it, vi, beforeEach } from 'vitest';
import { getViewer } from './viewer';
import { readViewerMetadata } from './viewer-metadata';
import type { ProfileView } from './types';
import { ApiError } from './api';
vi.mock('./viewer', () => ({ getViewer: vi.fn() }));
const viewer = { kind: 'signed-in' as const, me: { userId: 'viewer' } as ProfileView };
const privateRecord = { id: 'record', body: 'Private' };
const publicRecord = { id: 'record', body: 'Public' };
const identity = (record: { id: string }) => record.id;
beforeEach(() => vi.resetAllMocks());

it('never falls back to anonymous metadata after a signed-in visibility denial', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce(viewer);
  const read = vi
    .fn<(anonymous: boolean) => Promise<{ id: string; body: string }>>()
    .mockRejectedValueOnce(new ApiError(404, undefined, 'Not found'))
    .mockResolvedValueOnce(publicRecord);
  expect(await readViewerMetadata(read, identity)).toEqual({ seen: null, publicRecord: null });
  expect(read).toHaveBeenCalledExactlyOnceWith(false);
});
it('preserves public SEO for a genuine signed-out viewer', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce({ kind: 'anonymous' });
  const read = vi.fn(() => Promise.resolve(publicRecord));
  expect(await readViewerMetadata(read, identity)).toEqual({ seen: null, publicRecord });
  expect(read).toHaveBeenCalledExactlyOnceWith(true);
});
it('gates publication with the authenticated read but returns only the anonymous record for an allowed signed-in reader', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce(viewer);
  const read = vi
    .fn<(anonymous: boolean) => Promise<{ id: string; body: string }>>()
    .mockResolvedValueOnce(privateRecord)
    .mockResolvedValueOnce(publicRecord);
  expect(await readViewerMetadata(read, identity)).toEqual({ seen: privateRecord, publicRecord });
  expect(read.mock.calls).toEqual([[false], [true]]);
});
it('withholds a changed target or nonpublic record even when the authenticated reader can see the old entity', async () => {
  vi.mocked(getViewer).mockResolvedValueOnce(viewer);
  const read = vi
    .fn<(anonymous: boolean) => Promise<{ id: string; body: string }>>()
    .mockResolvedValueOnce(privateRecord)
    .mockResolvedValueOnce({ id: 'other', body: 'Other' });
  expect(await readViewerMetadata(read, identity)).toEqual({
    seen: privateRecord,
    publicRecord: null,
  });
});
it('does not publish metadata when the session is expired or unavailable', async () => {
  vi.mocked(getViewer)
    .mockResolvedValueOnce({ kind: 'expired' })
    .mockRejectedValueOnce(new Error('Unavailable'));
  const read = vi.fn(() => Promise.resolve(publicRecord));
  for (let i = 0; i < 2; i++)
    expect(await readViewerMetadata(read, identity)).toEqual({ seen: null, publicRecord: null });
  expect(read).not.toHaveBeenCalled();
});
