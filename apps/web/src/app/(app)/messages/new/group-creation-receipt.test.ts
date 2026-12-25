import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { createGroup } from '../messaging-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));

const viewerId = '0191bedb-95c0-7000-8000-000000000004';
const groupId = '0191bedb-95c0-7000-8000-000000000001';
const members = ['0191bedb-95c0-7000-8000-000000000002', '0191bedb-95c0-7000-8000-000000000003'];
const title = 'Proof of group';
const receipt = {
  conversation: { id: groupId, type: 'GROUP', title, ownRole: 'ADMIN' },
  omittedMembers: 1,
};
const call = [
  '/api/v1/conversations/group',
  {
    method: 'POST',
    body: { title, memberIds: members },
    expectedStatus: 201,
    noRetry: true,
    rejectRedirect: true,
  },
] as const;
const uncertain = { ok: false, code: 'GROUP_CREATION_UNCONFIRMED' };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: viewerId });
});

it('returns only the exact confirmed group identity and omission count, without Flight redirects', async () => {
  vi.mocked(api).mockResolvedValueOnce(receipt);
  await expect(createGroup(' ' + title + ' ', members, viewerId)).resolves.toEqual({
    ok: true,
    conversationId: groupId,
    omittedMembers: 1,
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me');
  expect(api).toHaveBeenNthCalledWith(2, ...call);
  expect(redirect).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});

it.each([
  null,
  undefined,
  { conversation: null, omittedMembers: 0 },
  { ...receipt, conversation: { ...receipt.conversation, id: '//elsewhere.invalid' } },
  { ...receipt, conversation: { ...receipt.conversation, title: 'Different group' } },
  { ...receipt, conversation: { ...receipt.conversation, type: 'DIRECT' } },
  { ...receipt, conversation: { ...receipt.conversation, ownRole: 'MEMBER' } },
  { ...receipt, omittedMembers: -1 },
  { ...receipt, omittedMembers: 2 },
  { ...receipt, omittedMembers: 0.5 },
])('never navigates or automatically repeats a malformed receipt (%j)', async (value) => {
  vi.mocked(api).mockResolvedValueOnce(value);
  await expect(createGroup(title, members, viewerId)).resolves.toEqual(uncertain);
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me');
  expect(api).toHaveBeenNthCalledWith(2, ...call);
  expect(redirect).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each([200, 202, 408, 503])('does not repeat ambiguous status %i', async (status) => {
  vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Unconfirmed'));
  await expect(createGroup(title, members, viewerId)).resolves.toEqual(uncertain);
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me');
  expect(api).toHaveBeenNthCalledWith(2, ...call);
});
it('does not repeat a transport failure; a definite refusal stays distinguishable', async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error('connection lost'));
  await expect(createGroup(title, members, viewerId)).resolves.toEqual(uncertain);
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me');
  expect(api).toHaveBeenNthCalledWith(2, ...call);
  vi.mocked(api)
    .mockReset()
    .mockResolvedValueOnce({ userId: viewerId })
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Not allowed'));
  await expect(createGroup(title, members, viewerId)).resolves.toMatchObject({
    ok: false,
    error: 'Not allowed',
  });
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenNthCalledWith(1, '/api/v1/users/me');
  expect(api).toHaveBeenNthCalledWith(2, ...call);
});

it('does not write a prior viewer’s selection under a different account', async () => {
  vi.mocked(api).mockReset().mockResolvedValueOnce({ userId: members[0] });
  await expect(createGroup(title, members, viewerId)).resolves.toEqual({
    ok: false,
    code: 'DRAFT_SCOPE_CHANGED',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
it('does not write when current viewer cannot be confirmed', async () => {
  vi.mocked(api).mockReset().mockRejectedValueOnce(new Error('unavailable'));
  await expect(createGroup(title, members, viewerId)).resolves.toEqual({
    ok: false,
    code: 'DRAFT_SCOPE_UNAVAILABLE',
  });
  expect(api).toHaveBeenCalledExactlyOnceWith('/api/v1/users/me');
});
