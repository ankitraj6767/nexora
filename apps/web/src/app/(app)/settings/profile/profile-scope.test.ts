import { beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';
import { getAccessToken } from '@/lib/session';
import { sessionBindingForId } from '../security/passkey-session';
import { readProfileScope } from './profile-scope';
vi.mock('@/lib/api', () => ({ api: vi.fn() }));
vi.mock('@/lib/session', () => ({ getAccessToken: vi.fn() }));
const owner = '0191bedb-95c0-7000-8000-000000000002';
const sid = '0191bedb-95c0-7000-8000-000000000003';
const other = '0191bedb-95c0-7000-8000-000000000004';
const binding = sessionBindingForId(owner, sid)!;
const token = (sub = owner, session = sid) =>
  'synthetic.' +
  Buffer.from(JSON.stringify({ sub, sid: session })).toString('base64url') +
  '.synthetic';
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getAccessToken).mockResolvedValue(token());
});
it('requires exact current session ID and owner before own API read', async () => {
  vi.mocked(getAccessToken).mockResolvedValueOnce(token(owner, other));
  expect(await readProfileScope(owner, binding)).toBeNull();
  expect(api).not.toHaveBeenCalled();
});
it.each([
  { userId: other, isSelf: true, handle: 'owner' },
  { userId: owner, isSelf: false, handle: 'owner' },
  { userId: owner, isSelf: true, handle: 'changed' },
])('rejects a foreign/mismatched current profile', async (receipt) => {
  vi.mocked(api).mockResolvedValueOnce(receipt);
  expect(await readProfileScope(owner, binding, 'owner')).toBeNull();
});
it('accepts only an authenticated own matching handle', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: true, handle: 'owner' });
  expect(await readProfileScope(owner, binding, 'owner')).toEqual({
    userId: owner,
    handle: 'owner',
  });
});
