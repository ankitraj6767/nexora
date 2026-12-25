import { beforeEach, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import {
  addMembers,
  removeMember,
  promoteMember,
  renameConversation,
  leaveConversation,
} from '../../messaging-actions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const chat = '0191bedb-95c0-7000-8000-000000000001';
const first = '0191bedb-95c0-7000-8000-000000000002';
const second = '0191bedb-95c0-7000-8000-000000000003';
const endpoint = '/api/v1/conversations/' + chat;
const uncertain = { ok: false, code: 'GROUP_MUTATION_UNCONFIRMED' };
const group = { id: chat, type: 'GROUP', title: 'Renamed', ownRole: 'ADMIN' };
const exact = { noRetry: true, rejectRedirect: true };
beforeEach(() => vi.resetAllMocks());

const voidActions = [
  {
    name: 'remove',
    action: () => removeMember(chat, first),
    path: endpoint + '/members/' + first,
    method: 'DELETE',
  },
  {
    name: 'promote',
    action: () => promoteMember(chat, first),
    path: endpoint + '/members/' + first + '/promote',
    method: 'POST',
  },
  {
    name: 'leave',
    action: () => leaveConversation(chat),
    path: endpoint + '/leave',
    method: 'POST',
  },
];
for (const entry of voidActions) {
  it(entry.name + ' requires exact 204 receipt and never starts a Flight redirect', async () => {
    vi.mocked(api).mockResolvedValueOnce(undefined);
    await expect(entry.action()).resolves.toEqual({ ok: true });
    expect(api).toHaveBeenCalledExactlyOnceWith(entry.path, {
      method: entry.method,
      expectedStatus: 204,
      ...exact,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });
  it.each([200, 202, 408, 503])(
    entry.name + ' ambiguous status %i is never a success or replay',
    async (status) => {
      vi.mocked(api).mockRejectedValueOnce(new ApiError(status, undefined, 'Unconfirmed'));
      await expect(entry.action()).resolves.toEqual(uncertain);
      expect(api).toHaveBeenCalledExactlyOnceWith(entry.path, {
        method: entry.method,
        expectedStatus: 204,
        ...exact,
      });
    },
  );
  it(entry.name + ' must respect definite backend denial', async () => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(404, undefined, 'Not found'));
    await expect(entry.action()).resolves.toMatchObject({ ok: false, error: 'Not found' });
    expect(api).toHaveBeenCalledTimes(1);
  });
}

it.each([0, 1, 2])(
  'returns only the authorized exact omitted count %i including all omitted, never identities',
  async (omittedMembers) => {
    vi.mocked(api).mockResolvedValueOnce({
      conversation: { ...group, participants: [{ userId: first }] },
      omittedMembers,
    });
    await expect(addMembers(chat, [first, second])).resolves.toEqual({ ok: true, omittedMembers });
    expect(api).toHaveBeenCalledExactlyOnceWith(endpoint + '/members', {
      method: 'POST',
      body: { memberIds: [first, second] },
      expectedStatus: 200,
      ...exact,
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  },
);
it.each([
  null,
  { conversation: { ...group, id: first }, omittedMembers: 0 },
  { conversation: { ...group, type: 'DIRECT' }, omittedMembers: 0 },
  { conversation: { ...group, ownRole: 'MEMBER' }, omittedMembers: 0 },
  { conversation: group, omittedMembers: -1 },
  { conversation: group, omittedMembers: 3 },
  { conversation: group, omittedMembers: 0.5 },
  { conversation: group },
])('does not confirm missing or mismatched add receipt %j', async (value) => {
  vi.mocked(api).mockResolvedValueOnce(value);
  await expect(addMembers(chat, [first, second])).resolves.toEqual(uncertain);
  expect(api).toHaveBeenCalledTimes(1);
});
it('renames only on the returned intended administrable group with exact title', async () => {
  vi.mocked(api).mockResolvedValueOnce(group);
  await expect(renameConversation(chat, ' Renamed ')).resolves.toEqual({ ok: true });
  expect(api).toHaveBeenCalledExactlyOnceWith(endpoint, {
    method: 'PATCH',
    body: { title: 'Renamed' },
    expectedStatus: 200,
    ...exact,
  });
  expect(revalidatePath).not.toHaveBeenCalled();
});
it.each([
  null,
  { ...group, id: first },
  { ...group, title: 'Different' },
  { ...group, ownRole: 'MEMBER' },
  { ...group, type: 'DIRECT' },
])('does not confirm mismatched rename %j', async (value) => {
  vi.mocked(api).mockResolvedValueOnce(value);
  await expect(renameConversation(chat, 'Renamed')).resolves.toEqual(uncertain);
  expect(api).toHaveBeenCalledTimes(1);
});
it('add and rename transport failures are uncertain, not a replay or a fake success', async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error('transport lost'));
  await expect(addMembers(chat, [first])).resolves.toEqual(uncertain);
  expect(api).toHaveBeenCalledTimes(1);
  vi.mocked(api).mockReset().mockRejectedValueOnce(new Error('transport lost'));
  await expect(renameConversation(chat, 'Renamed')).resolves.toEqual(uncertain);
  expect(api).toHaveBeenCalledTimes(1);
});
it('rejects invalid IDs, duplicates and empty names without issuing a write', async () => {
  await expect(addMembers('invalid', [first])).resolves.toMatchObject({ ok: false });
  await expect(addMembers(chat, [first, first])).resolves.toMatchObject({ ok: false });
  await expect(removeMember(chat, 'invalid')).resolves.toMatchObject({ ok: false });
  await expect(promoteMember('invalid', first)).resolves.toMatchObject({ ok: false });
  await expect(renameConversation(chat, ' ')).resolves.toMatchObject({ ok: false });
  await expect(leaveConversation('invalid')).resolves.toMatchObject({ ok: false });
  expect(api).not.toHaveBeenCalled();
});
