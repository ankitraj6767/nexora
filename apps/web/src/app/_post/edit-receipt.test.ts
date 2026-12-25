import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import { editPost } from './post-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/lib/people', () => ({ hydratePeople: vi.fn(), personName: vi.fn() }));
vi.mock('@/lib/conversations', () => ({ conversationTitle: vi.fn(), isIncomingRequest: vi.fn() }));
vi.mock('@/lib/seo', () => ({ absoluteUrl: vi.fn() }));
vi.mock('../(app)/messages/messaging-actions', () => ({ sendMessage: vi.fn() }));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));

const id = '11111111-1111-4111-8111-111111111111';
const postPath = `/api/v1/posts/${id}`;

beforeEach(() => vi.resetAllMocks());

it('returns one confirmed edit receipt without embedding any route revalidation', async () => {
  const receipt = {
    id,
    isOwn: true,
    body: 'Revised fixture',
    locationName: 'Pune',
    feeling: 'GRATEFUL',
    entities: [],
    editedAt: '2026-12-25T15:00:00Z',
  };
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(
    await editPost(id, {
      body: ' Revised fixture ',
      location: { name: 'Pune' },
      feeling: 'GRATEFUL',
    }),
  ).toEqual({ ok: true, post: receipt });
  expect(api).toHaveBeenCalledExactlyOnceWith(postPath, {
    method: 'PATCH',
    body: { body: 'Revised fixture', location: { name: 'Pune' }, feeling: 'GRATEFUL' },
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('retains explicit clear flags and never sends an extra action', async () => {
  const receipt = {
    id,
    isOwn: true,
    body: 'Unchanged fixture',
    entities: [],
    editedAt: '2026-12-25T15:00:00Z',
  };
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await editPost(id, { clearLocation: true, clearFeeling: true })).toEqual({
    ok: true,
    post: receipt,
  });
  expect(api).toHaveBeenCalledExactlyOnceWith(postPath, {
    method: 'PATCH',
    body: { clearLocation: true, clearFeeling: true },
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('keeps the backend refusal authoritative and does not invalidate any route', async () => {
  vi.mocked(api).mockRejectedValueOnce(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'Fixture edit refusal' } }, ''),
  );
  expect(await editPost(id, { body: 'Synthetic change' })).toEqual({
    ok: false,
    error: 'Fixture edit refusal',
    code: 'FORBIDDEN',
  });
  expect(api).toHaveBeenCalledOnce();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it('does not make an unauthorized or empty edit request', async () => {
  expect((await editPost('not-a-post', { body: 'Synthetic change' })).ok).toBe(false);
  expect((await editPost(id, {})).ok).toBe(false);
  expect(api).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});
