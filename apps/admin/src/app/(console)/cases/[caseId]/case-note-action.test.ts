import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { ApiError, api } from '@/lib/api';
import { addCaseNote } from './actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const caseId = '00000000-0000-4000-8000-000000000001';
const body = 'A synthetic ordinary reviewer note.';
const path = `/api/v1/moderation/cases/${caseId}/notes`;
const note = {
  noteId: '00000000-0000-4000-8000-000000000002',
  authorId: '00000000-0000-4000-8000-000000000003',
  byYou: true,
  kind: 'COMMENT',
  body,
  createdAt: '2026-12-01T00:00:00.000041Z',
};
const older = {
  ...note,
  noteId: '00000000-0000-4000-8000-000000000004',
  createdAt: '2026-12-01T00:00:00.000040Z',
};
const page = { items: [older, note], nextCursor: null, totalCount: null };

beforeEach(() => {
  vi.resetAllMocks();
});

describe('case note authoritative readback', () => {
  it('returns a verified append and the exact authorized notes read, in server order', async () => {
    vi.mocked(api).mockResolvedValueOnce(note).mockResolvedValueOnce(page);
    const result = await addCaseNote(caseId, ` ${body} `, {});
    expect(api).toHaveBeenNthCalledWith(1, path, {
      method: 'POST',
      body: { body },
      expectedStatus: 201,
    });
    expect(api).toHaveBeenNthCalledWith(2, `${path}?limit=50`, {
      expectedStatus: 200,
      cache: 'no-store',
    });
    expect(api).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ recorded: true, notes: { status: 'ok', data: page } });
    expect(result).not.toHaveProperty('note');
    expect(result.success).toContain('Notes cannot be edited or deleted');
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('preserves the exact authorized cursor and never appends a receipt to a different page', async () => {
    const pagination = { items: [older], nextCursor: 'next', totalCount: null };
    vi.mocked(api).mockResolvedValueOnce(note).mockResolvedValueOnce(pagination);
    const result = await addCaseNote(caseId, body, { cursor: 'opaque+cursor=' });
    expect(api).toHaveBeenNthCalledWith(2, `${path}?cursor=opaque%2Bcursor%3D&limit=50`, {
      expectedStatus: 200,
      cache: 'no-store',
    });
    expect(result.notes).toEqual({ status: 'ok', data: pagination });
    expect(JSON.stringify(result)).not.toContain(note.noteId);
  });

  it('reports the confirmed append but reveals no receipt text on a newly refused read', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce(note)
      .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
    const result = await addCaseNote(caseId, body, {});
    expect(result).toMatchObject({ recorded: true, notes: { status: 'forbidden' } });
    expect(result.error).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(body);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('does not retry or report a failed write after a confirmed append and unavailable read', async () => {
    vi.mocked(api).mockResolvedValueOnce(note).mockRejectedValueOnce(new TypeError('offline'));
    const result = await addCaseNote(caseId, body, {});
    expect(result).toMatchObject({ recorded: true, notes: { status: 'error' } });
    expect(result.error).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(body);
    expect(api).toHaveBeenCalledTimes(2);
  });

  it('does not read or disclose if the pane was unavailable at submission', async () => {
    vi.mocked(api).mockResolvedValueOnce(note);
    const result = await addCaseNote(caseId, body);
    expect(result.recorded).toBe(true);
    expect(result.notes).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(body);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('does not re-read or claim a note was added when validation or permission fails', async () => {
    expect((await addCaseNote(caseId, 'ok', {})).error).toBeTruthy();
    expect(api).not.toHaveBeenCalled();
    vi.mocked(api).mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
    const result = await addCaseNote(caseId, body, {});
    expect(result.error).toContain('moderation:case:comment');
    expect(result.recorded).toBeUndefined();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('holds missing/mismatched receipt or uncertain transport without a second request', async () => {
    vi.mocked(api)
      .mockResolvedValueOnce({ ...note, byYou: false })
      .mockRejectedValueOnce(new TypeError('offline'));
    expect(await addCaseNote(caseId, body, {})).toEqual({ unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(1);
    expect(await addCaseNote(caseId, body, {})).toEqual({ unconfirmed: true });
    expect(api).toHaveBeenCalledTimes(2);
  });
  it.each([
    { ...note, body: 'A different synthetic note.' },
    new ApiError(200, undefined, 'Unexpected success'),
    new ApiError(408, undefined, 'Uncertain timeout'),
  ])('does not confirm or reread after a contradictory note receipt (%s)', async (receipt) => {
    if (receipt instanceof ApiError) vi.mocked(api).mockRejectedValueOnce(receipt);
    else vi.mocked(api).mockResolvedValueOnce(receipt);
    expect(await addCaseNote(caseId, body, {})).toEqual({ unconfirmed: true });
    expect(api).toHaveBeenCalledOnce();
  });
});
