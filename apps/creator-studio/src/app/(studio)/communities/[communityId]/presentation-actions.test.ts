import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { checkedPresentation, isNativeCommunityName } from './presentation-receipt';
import { readPresentation, updatePresentation } from './presentation-actions';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003';
const me = { userId: owner, isSelf: true };
const raw = {
  id,
  ownerId: owner,
  slug: 'fixture-community',
  name: 'Fixture community',
  description: 'Original',
  category: 'Work',
  viewerRole: 'OWNER',
  viewerBanned: false,
  viewerRequestPending: false,
  canRead: true,
  visibility: 'PRIVATE',
  approvalRequired: true,
  postApprovalRequired: true,
  memberInviteEnabled: false,
};
const base = checkedPresentation(raw, id, owner)!;
const read = { method: 'GET', expectedStatus: 200, cache: 'no-store' };
const path = '/api/v1/communities/' + id;
beforeEach(() => vi.resetAllMocks());
function current(value: unknown = raw) {
  return vi.mocked(api).mockResolvedValueOnce(me).mockResolvedValueOnce(value);
}
it('current owner reads exact presentation; old native optional values map to blank and wrong scope never confirms', async () => {
  current();
  expect(await readPresentation(base)).toEqual({ saved: base });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [path, read],
  ]);
  expect(
    checkedPresentation({ ...raw, description: null, category: undefined }, id, owner)?.values,
  ).toEqual({ name: raw.name, description: '', category: '' });
  for (const invalid of [
    { ...raw, id: other },
    { ...raw, ownerId: other },
    { ...raw, viewerRole: 'MODERATOR' },
    { ...raw, viewerBanned: true },
    { ...raw, viewerRequestPending: true },
    { ...raw, canRead: false },
    { ...raw, description: 42 },
  ])
    expect(checkedPresentation(invalid, id, owner)).toBeNull();
});
it('one sparse exact name/description/category owner edit retains other state and native trim', async () => {
  const description = '\u00a0Synthetic description\nsecond line\u00a0';
  const changed = {
    ...raw,
    name: 'Revised',
    description,
    category: 'Learning',
    visibility: 'RESTRICTED',
  };
  current().mockResolvedValueOnce(changed);
  const saved = await updatePresentation(base, {
    name: '  Revised  ',
    description: '  ' + description + '  ',
    category: ' Learning ',
  });
  expect(saved.saved?.values).toEqual({ name: 'Revised', description, category: 'Learning' });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [path, read],
    [
      path,
      {
        method: 'PATCH',
        body: { name: 'Revised', description, category: 'Learning' },
        expectedStatus: 200,
      },
    ],
  ]);
});
it('explicit blank clears optional description and category; native null receipt accepted', async () => {
  current().mockResolvedValueOnce({ ...raw, description: null, category: null });
  expect(
    (await updatePresentation(base, { ...base.values, description: ' \t\n ', category: '' })).saved
      ?.values,
  ).toEqual({ name: raw.name, description: '', category: '' });
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: { description: '', category: '' },
    expectedStatus: 200,
  });
});
it('limit validation is native UTF-16, refuses overflow without reads, leaves name required', async () => {
  for (const [field, invalid] of [
    ['name', ''],
    ['name', '😀'.repeat(60) + 'x'],
    ['description', 'x'.repeat(2001)],
    ['category', 'x'.repeat(49)],
  ] as const) {
    expect(
      (await updatePresentation(base, { ...base.values, [field]: invalid })).fieldErrors?.[field],
    ).toBeDefined();
  }
  expect(api).not.toHaveBeenCalled();
  const updated = {
    name: '😀'.repeat(60),
    description: 'x'.repeat(2000),
    category: 'x'.repeat(48),
  };
  current().mockResolvedValueOnce({ ...raw, ...updated });
  expect((await updatePresentation(base, updated)).saved?.values).toEqual(updated);
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: updated,
    expectedStatus: 200,
  });
});
it('owner changed before write: no native resource read or mutation; demotion or stale changed field only read', async () => {
  vi.mocked(api).mockResolvedValueOnce({ userId: other, isSelf: true });
  expect((await updatePresentation(base, { ...base.values, name: 'New' })).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(1);
  current({ ...raw, viewerRole: 'MODERATOR' });
  expect((await updatePresentation(base, { ...base.values, name: 'New' })).check).toBe(true);
  current({ ...raw, name: 'Current' });
  expect((await updatePresentation(base, { ...base.values, name: 'New' })).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(5);
  expect(vi.mocked(api).mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
});
it('untouched changed field stays current; no-op never PATCHes', async () => {
  const latest = { ...raw, category: 'Current category', approvalRequired: false };
  current(latest).mockResolvedValueOnce({ ...latest, name: 'New' });
  expect(
    (await updatePresentation(base, { ...base.values, name: 'New' })).saved?.values.category,
  ).toBe(latest.category);
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: { name: 'New' },
    expectedStatus: 200,
  });
  current(latest);
  expect((await updatePresentation(base, base.values)).saved?.values.category).toBe(
    latest.category,
  );
  expect(api).toHaveBeenCalledTimes(5);
});
it.each([
  { ...raw, name: 'Wrong' },
  { ...raw, name: 'New', ownerId: other },
  new ApiError(503, undefined, 'Unknown'),
])('ambiguous write or wrong exact receipt never reports success or replays', async (result) => {
  const m = current();
  if (result instanceof Error) m.mockRejectedValueOnce(result);
  else m.mockResolvedValueOnce(result);
  const response = await updatePresentation(base, { ...base.values, name: 'New' });
  expect(response.check).toBe(true);
  expect(response.saved).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});

it('preserves native Java nonbreaking-only valid name exactly and rejects native-blank Unicode name before any write', async () => {
  for (const name of ['\u00A0', '\u2007', '\u202F', '\uFEFF'])
    expect(isNativeCommunityName(name)).toBe(true);
  for (const name of ['', '\t\n', '\u1680\u2000\u2006\u2008\u200A\u2028\u2029\u205F\u3000']) {
    expect(isNativeCommunityName(name)).toBe(false);
    expect(checkedPresentation({ ...raw, name }, id, owner)).toBeNull();
    expect(
      (await updatePresentation(base, { ...base.values, name })).fieldErrors?.name,
    ).toBeDefined();
  }
  expect(api).not.toHaveBeenCalled();
  const name = '\u00A0';
  current().mockResolvedValueOnce({ ...raw, name });
  const saved = (await updatePresentation(base, { ...base.values, name })).saved;
  expect(saved?.values.name).toBe(name);
  expect(api).toHaveBeenNthCalledWith(3, path, {
    method: 'PATCH',
    body: { name },
    expectedStatus: 200,
  });
  if (!saved) throw Error('Missing native receipt');
  current({ ...raw, name }).mockResolvedValueOnce({ ...raw, name, category: 'Revised' });
  expect(
    (await updatePresentation(saved, { ...saved.values, category: 'Revised' })).saved?.values.name,
  ).toBe(name);
  expect(api).toHaveBeenNthCalledWith(6, path, {
    method: 'PATCH',
    body: { category: 'Revised' },
    expectedStatus: 200,
  });
});
