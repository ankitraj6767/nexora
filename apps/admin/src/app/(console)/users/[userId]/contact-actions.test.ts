import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { revealContact } from './actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const userId = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const reason = 'Synthetic contact access review reason';
const email = 'synthetic@example.invalid';
beforeEach(() => vi.resetAllMocks());
it('reads exact native target and one field only with recorded justification and no retry', async () => {
  vi.mocked(api).mockResolvedValue({ userId, email });
  const result = await revealContact(userId, ` ${reason} `);
  expect(result.contact).toEqual({ userId, email });
  expect(result.success).toBeDefined();
  expect(api).toHaveBeenCalledExactlyOnceWith(`/api/v1/admin/users/${userId}/contact`, {
    method: 'GET',
    cache: 'no-store',
    expectedStatus: 200,
    noRetry: true,
    justification: reason,
  });
});
it.each([{ userId }, { userId, email: null }])(
  'valid tombstone receipt preserves missing email %j',
  async (raw) => {
    vi.mocked(api).mockResolvedValue(raw);
    const result = await revealContact(userId, reason);
    expect(result.contact).toEqual({ userId });
    expect(result.success).toBeDefined();
  },
);
it.each([
  null,
  [],
  { userId: other, email },
  { userId, email, phone: 'synthetic' },
  { userId, email: 123 },
  { userId, email: '' },
  { userId, email: ' ' },
  { userId, email: 'x'.repeat(321) },
])(
  'withholds incorrect/malformed/unexpected contact fields and prevents replay %j',
  async (raw) => {
    vi.mocked(api).mockResolvedValue(raw);
    const result = await revealContact(userId, reason);
    expect(result.actionUnconfirmed).toBe(true);
    expect(result.contact).toBeUndefined();
    expect(result.success).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(email);
    expect(api).toHaveBeenCalledOnce();
  },
);
it.each(['short', 'x'.repeat(501)])('invalid justification sends no read', async (invalid) => {
  expect((await revealContact(userId, invalid)).error).toBeDefined();
  expect(api).not.toHaveBeenCalled();
});
it('malformed target sends no read', async () => {
  expect((await revealContact('invalid', reason)).error).toBeDefined();
  expect(api).not.toHaveBeenCalled();
});
it('native refusal retains permission feedback, no exposed contact or retry', async () => {
  vi.mocked(api).mockRejectedValue(
    new ApiError(403, { error: { code: 'FORBIDDEN', message: 'No access' } }, 'No access'),
  );
  const result = await revealContact(userId, reason);
  expect(result.error).toContain('admin:user:contact:read:case');
  expect(result.contact).toBeUndefined();
  expect(api).toHaveBeenCalledOnce();
});
it('transport uncertainty never leaks upstream data or repeats the audited read', async () => {
  vi.mocked(api).mockRejectedValue(new Error(email));
  const result = await revealContact(userId, reason);
  expect(result.actionUnconfirmed).toBe(true);
  expect(JSON.stringify(result)).not.toContain(email);
  expect(api).toHaveBeenCalledOnce();
});
