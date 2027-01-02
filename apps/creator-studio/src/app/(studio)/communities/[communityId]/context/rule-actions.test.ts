import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import { addRule, editRule, reviewRules } from './rule-actions';
import { checkedRules, type RuleScope, type RuleDraft } from './rule-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const actor = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002',
  other = '00000000-0000-4000-8000-000000000003',
  a = '00000000-0000-4000-8000-000000000004',
  b = '00000000-0000-4000-8000-000000000005',
  c = '00000000-0000-4000-8000-000000000006';
const scope: RuleScope = { actor, communityId: id, role: 'OWNER', slug: 'fixture' };
const me = { userId: actor, isSelf: true };
const community = {
  id,
  ownerId: actor,
  name: 'Fixture',
  slug: scope.slug,
  visibility: 'PRIVATE',
  viewerRole: 'OWNER',
  memberCount: 3,
  postCount: 0,
  approvalRequired: true,
  postApprovalRequired: true,
  viewerBanned: false,
  viewerRequestPending: false,
  canRead: true,
  quarantined: false,
  createdAt: '2026-12-27T00:00:00Z',
};
const native = [
  { id: a, sortOrder: 2, title: 'First', description: 'Detail' },
  { id: b, sortOrder: 7, title: 'Another', description: null },
];
const base = checkedRules(native)!;
const path = '/api/v1/communities/' + id,
  rulesPath = path + '/rules';
const read = { expectedStatus: 200, cache: 'no-store' };
const draft: RuleDraft = { title: 'New rule', description: '' };
const created = { id: c, sortOrder: 10, title: draft.title, description: null };
beforeEach(() => vi.resetAllMocks());
function snapshot(rules: unknown = native, view: unknown = community) {
  return vi
    .mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce(rules)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(view);
}
it('native201 exact new stable number may skip retired rules; exact readback and no retry', async () => {
  snapshot().mockResolvedValueOnce(created);
  snapshot([...native, created]);
  const result = await addRule(scope, base, { title: ' New rule ', description: ' \t ' });
  expect(result).toEqual({
    status: 'saved',
    rule: checkedRules([created])?.[0],
    rules: checkedRules([...native, created]),
  });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    [path, read],
    [rulesPath, read],
    ['/api/v1/users/me', read],
    [path, read],
    [rulesPath, { method: 'POST', body: draft, expectedStatus: 201, noRetry: true }],
    ['/api/v1/users/me', read],
    [path, read],
    [rulesPath, read],
    ['/api/v1/users/me', read],
    [path, read],
  ]);
});
it('native200 sparse optional-description clear preserves exact rule number/title', async () => {
  const revised = { ...native[0], description: null };
  snapshot().mockResolvedValueOnce(revised);
  snapshot([revised, native[1]]);
  const result = await editRule(scope, base, a, { title: 'First', description: ' ' });
  expect(result).toEqual({
    status: 'saved',
    rule: checkedRules([revised])?.[0],
    rules: checkedRules([revised, native[1]]),
  });
  expect(api).toHaveBeenNthCalledWith(6, rulesPath + '/' + a, {
    method: 'PATCH',
    body: { description: '' },
    expectedStatus: 200,
    noRetry: true,
  });
});
it('current moderator uses same native role, stale actor/role or any changed baseline never writes', async () => {
  const moderator = { ...community, ownerId: other, viewerRole: 'MODERATOR' };
  snapshot(native, moderator).mockResolvedValueOnce(created);
  snapshot([...native, created], moderator);
  expect((await addRule({ ...scope, role: 'MODERATOR' }, base, draft)).status).toBe('saved');
  vi.resetAllMocks();
  vi.mocked(api).mockResolvedValueOnce({ userId: other, isSelf: true });
  expect(await addRule(scope, base, draft)).toMatchObject({
    status: 'review',
    outcome: 'not-sent',
  });
  expect(api).toHaveBeenCalledTimes(1);
  snapshot(native, moderator);
  expect(await addRule(scope, base, draft)).toMatchObject({
    status: 'review',
    outcome: 'not-sent',
  });
  expect(api).toHaveBeenCalledTimes(3);
  vi.resetAllMocks();
  snapshot([{ ...native[0], title: 'Changed' }, native[1]]);
  expect(await editRule(scope, base, a, draft)).toMatchObject({
    status: 'review',
    outcome: 'not-sent',
  });
  expect(api).toHaveBeenCalledTimes(5);
  expect(vi.mocked(api).mock.calls.every(([, options]) => options?.method === undefined)).toBe(
    true,
  );
});
it('native malformed and overflow drafts rejected pre-read; nonbreaking valid title preserved', async () => {
  for (const input of [
    { title: '\u2003', description: '' },
    { title: 'x'.repeat(161), description: '' },
    { title: 'ok', description: 'x'.repeat(1001) },
  ])
    expect((await addRule(scope, base, input)).status).toBe('rejected');
  expect(api).not.toHaveBeenCalled();
  const title = '\u00A0';
  snapshot().mockResolvedValueOnce({ ...created, title });
  snapshot([...native, { ...created, title }]);
  expect((await addRule(scope, base, { title, description: '' })).status).toBe('saved');
  expect(api).toHaveBeenNthCalledWith(6, rulesPath, {
    method: 'POST',
    body: { title, description: '' },
    expectedStatus: 201,
    noRetry: true,
  });
});
it.each([
  { ...created, id: a },
  { ...created, sortOrder: 7 },
  { ...created, title: 'Wrong' },
  { ...created, description: 'Wrong' },
])('invalid native creation receipt %j is unknown and no readback/replay', async (receipt) => {
  snapshot().mockResolvedValueOnce(receipt);
  expect(await addRule(scope, base, draft)).toMatchObject({ status: 'review', outcome: 'unknown' });
  expect(api).toHaveBeenCalledTimes(6);
});
it('lost POST exact receipt and confirmed-201 but unavailable current read never infer addition from matching text', async () => {
  snapshot().mockRejectedValueOnce(Error('lost'));
  expect(await addRule(scope, base, draft)).toMatchObject({ status: 'review', outcome: 'unknown' });
  expect(api).toHaveBeenCalledTimes(6);
  vi.resetAllMocks();
  snapshot().mockResolvedValueOnce(created);
  snapshot([...native, { ...created, id: other }]);
  expect(await addRule(scope, base, draft)).toMatchObject({ status: 'review', outcome: 'unknown' });
  expect(api).toHaveBeenCalledTimes(11);
  vi.resetAllMocks();
  snapshot()
    .mockResolvedValueOnce(created)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'Denied'));
  expect(await addRule(scope, base, draft)).toMatchObject({ status: 'review', outcome: 'unknown' });
  expect(api).toHaveBeenCalledTimes(7);
});
it('edit only exact id/number, no-op skips write; definite native error stays rejected', async () => {
  snapshot();
  expect((await editRule(scope, base, a, { title: 'First', description: 'Detail' })).status).toBe(
    'saved',
  );
  expect(api).toHaveBeenCalledTimes(5);
  vi.resetAllMocks();
  snapshot().mockResolvedValueOnce({
    ...native[0],
    title: 'New rule',
    description: null,
    sortOrder: 3,
  });
  expect(await editRule(scope, base, a, draft)).toMatchObject({
    status: 'review',
    outcome: 'unknown',
  });
  expect(api).toHaveBeenCalledTimes(6);
  vi.resetAllMocks();
  snapshot().mockRejectedValueOnce(new ApiError(400, undefined, 'Invalid'));
  expect(await editRule(scope, base, a, draft)).toEqual({ status: 'rejected', message: 'Invalid' });
  expect(api).toHaveBeenCalledTimes(6);
});
it('fresh rule-only review rechecks originating actor and exact current role after bounded list', async () => {
  snapshot();
  expect(await reviewRules(scope)).toEqual({ status: 'ready', value: base });
  expect(api).toHaveBeenCalledTimes(5);
  vi.resetAllMocks();
  vi.mocked(api)
    .mockResolvedValueOnce(me)
    .mockResolvedValueOnce(community)
    .mockResolvedValueOnce(native)
    .mockResolvedValueOnce({ userId: other, isSelf: true });
  expect(await reviewRules(scope)).toEqual({ status: 'unavailable' });
  expect(api).toHaveBeenCalledTimes(4);
});
