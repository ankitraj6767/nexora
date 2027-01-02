import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  createPage,
  checkCreatedPage,
  updatePage,
  setPageState,
  requestVerification,
} from './actions';
import { managedPage } from './page-receipt';
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
const owner = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const requested = {
  slug: 'synthetic-page',
  name: 'Synthetic page',
  category: 'Creator',
  description: 'Synthetic description',
};
const raw = {
  ...requested,
  id,
  ownerUserId: owner,
  viewerRole: 'ADMIN',
  state: 'DRAFT',
  contactEmail: 'fixture@example.test',
  contactPhone: '+1234567890',
  websiteUrl: 'https://example.test',
};
const base = managedPage(raw)!;
const published = { ...raw, state: 'PUBLISHED' };
const read = { method: 'GET', cache: 'no-store', expectedStatus: 200 };
beforeEach(() => vi.resetAllMocks());
function actor() {
  return vi.mocked(api).mockResolvedValueOnce({ userId: owner, isSelf: true });
}
it('creates exact own draft founder ADMIN, no unverified redirect', async () => {
  actor().mockResolvedValueOnce(raw);
  expect(await createPage(requested)).toEqual({ saved: base });
  expect(vi.mocked(api).mock.calls).toEqual([
    ['/api/v1/users/me', read],
    ['/api/v1/pages', { method: 'POST', body: requested, expectedStatus: 201 }],
  ]);
});
it.each([
  { ...raw, ownerUserId: other },
  { ...raw, state: 'PUBLISHED' },
  { ...raw, viewerRole: 'EDITOR' },
  { ...raw, id: 'bad' },
  { ...raw, slug: 'different' },
  null,
])('rejects mismatched creation receipt %j', async (response) => {
  actor().mockResolvedValueOnce(response);
  expect((await createPage(requested)).check).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});
it('ambiguous create resolves only exact own unique draft through by-slug GET', async () => {
  actor().mockRejectedValueOnce(Error('transport'));
  expect((await createPage(requested)).check).toBe(true);
  actor().mockResolvedValueOnce(raw);
  expect(await checkCreatedPage(requested)).toEqual({ saved: base });
  expect(api).toHaveBeenNthCalledWith(4, '/api/v1/pages/by-slug/synthetic-page', read);
  expect(vi.mocked(api).mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(1);
});
it('edits only dirty fields, preserving omitted contact fields and exact receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce({ ...raw, name: 'Revised' });
  expect((await updatePage(base, { ...base.values, name: ' Revised ' })).saved?.values.name).toBe(
    'Revised',
  );
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/pages/${id}`, {
    method: 'PATCH',
    body: { name: 'Revised' },
    expectedStatus: 200,
  });
});
it('rejects stale page/role, malformed missing fields and inaccurate edit receipt', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce({ ...raw, viewerRole: 'EDITOR' })
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce({ ...raw, name: 'Other' });
  expect((await updatePage(base, { ...base.values, name: 'Revised' })).check).toBe(true);
  expect((await updatePage(base, { ...base.values, name: 'Revised' })).check).toBe(true);
  expect(await updatePage(base, { ...base.values, contactEmail: undefined! })).toHaveProperty(
    'error',
  );
  expect(api).toHaveBeenCalledTimes(3);
});
it('publishes exact page only in current expected state, confirms 200 exact state', async () => {
  vi.mocked(api).mockResolvedValueOnce(raw).mockResolvedValueOnce(published);
  expect((await setPageState(base, 'PUBLISHED')).saved?.state).toBe('PUBLISHED');
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/pages/${id}/state`, {
    method: 'POST',
    body: { state: 'PUBLISHED' },
    expectedStatus: 200,
  });
});
it('rejects stale state and invalid transition without publication write', async () => {
  vi.mocked(api).mockResolvedValueOnce(published);
  expect((await setPageState(base, 'PUBLISHED')).check).toBe(true);
  expect(await setPageState(base, 'UNPUBLISHED')).toHaveProperty('error');
  expect(api).toHaveBeenCalledTimes(1);
});
it('verification never truncates evidence, requires own published role and exact request identity/status', async () => {
  expect(
    await requestVerification(id, Array.from({ length: 11 }, (_, i) => String(i)).join('\n')),
  ).toHaveProperty('error');
  expect(await requestVerification(id, 'x'.repeat(501))).toHaveProperty('error');
  expect(api).not.toHaveBeenCalled();
  actor().mockResolvedValueOnce(published).mockResolvedValueOnce({
    id: other,
    pageId: id,
    requestedBy: owner,
    state: 'PENDING',
    createdAt: '2026-12-25T00:00:00Z',
  });
  expect(await requestVerification(id, ' first \n second ')).toEqual({ requestId: other });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/pages/${id}/verification`, {
    method: 'POST',
    body: { evidence: ['first', 'second'] },
    expectedStatus: 201,
  });
});
it('verification ambiguous/no exact request identity never reports submitted or replays', async () => {
  actor()
    .mockResolvedValueOnce(published)
    .mockRejectedValueOnce(new ApiError(503, undefined, 'unknown'));
  const result = await requestVerification(id, 'one');
  expect(result.check).toBe(true);
  expect(result.requestId).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(3);
});

it('changes the action link as an exact pair, and explicitly clears both fields', async () => {
  const existing = { ...raw, ctaType: 'BOOK_NOW', ctaUrl: 'https://example.test/old' };
  const page = managedPage(existing)!;
  const revised = { ...existing, ctaUrl: 'https://example.test/new' };
  vi.mocked(api).mockResolvedValueOnce(existing).mockResolvedValueOnce(revised);
  expect(
    (await updatePage(page, { ...page.values, ctaUrl: revised.ctaUrl })).saved?.values.ctaUrl,
  ).toBe(revised.ctaUrl);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/pages/${id}`, {
    method: 'PATCH',
    body: { ctaType: 'BOOK_NOW', ctaUrl: revised.ctaUrl },
    expectedStatus: 200,
  });
  vi.mocked(api)
    .mockResolvedValueOnce(revised)
    .mockResolvedValueOnce({ ...raw, ctaType: null, ctaUrl: null });
  const current = managedPage(revised)!;
  expect(
    (await updatePage(current, { ...current.values, ctaType: '', ctaUrl: '' })).saved?.values
      .ctaType,
  ).toBe('');
  expect(api).toHaveBeenNthCalledWith(4, `/api/v1/pages/${id}`, {
    method: 'PATCH',
    body: { ctaType: '', ctaUrl: '' },
    expectedStatus: 200,
  });
});
it('does not write an invalid action or overwrite a concurrent changed CTA pair', async () => {
  for (const draft of [
    { ...base.values, ctaType: 'SHOP_NOW', ctaUrl: 'http://example.test' },
    { ...base.values, ctaType: 'CALL', contactPhone: '' },
    { ...base.values, ctaType: 'EMAIL', ctaUrl: 'https://example.test' },
    { ...base.values, ctaType: 'UNKNOWN' },
  ])
    expect((await updatePage(base, draft)).error).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValueOnce({ ...raw, ctaType: 'CALL' });
  expect((await updatePage(base, { ...base.values, ctaType: 'EMAIL' })).check).toBe(true);
  expect(api).toHaveBeenCalledOnce();
});

it('preserves an existing native CTA receipt when a browser cannot parse its native URI', async () => {
  const native = { ...raw, ctaType: 'BOOK_NOW', ctaUrl: 'https://example.test:65536/book' };
  const stored = managedPage(native);
  expect(stored?.values.ctaUrl).toBe(native.ctaUrl);
  if (!stored) throw Error('Native CTA was rejected');
  vi.mocked(api)
    .mockResolvedValueOnce(native)
    .mockResolvedValueOnce({ ...native, name: 'Changed' });
  expect(
    (await updatePage(stored, { ...stored.values, name: 'Changed' })).saved?.values.ctaUrl,
  ).toBe(native.ctaUrl);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/pages/${id}`, {
    method: 'PATCH',
    body: { name: 'Changed' },
    expectedStatus: 200,
  });
  expect(managedPage({ ...raw, ctaType: 'CALL', ctaUrl: 'https://example.test' })).toBeNull();
});

it.each([
  ['CALL', 'contactPhone', '+19876543210'],
  ['EMAIL', 'contactEmail', 'other@example.test'],
] as const)(
  'refuses stale reviewed destination before activating %s',
  async (type, destination, changed) => {
    vi.mocked(api).mockResolvedValueOnce({ ...raw, [destination]: changed });
    expect((await updatePage(base, { ...base.values, ctaType: type })).check).toBe(true);
    expect(api).toHaveBeenCalledOnce();
  },
);
it('refuses contact edit if fresh CTA changed to use that contact, but unrelated name remains sparse', async () => {
  const fresh = { ...raw, ctaType: 'CALL' };
  vi.mocked(api).mockResolvedValueOnce(fresh);
  expect((await updatePage(base, { ...base.values, contactPhone: '+19876543210' })).check).toBe(
    true,
  );
  expect(api).toHaveBeenCalledOnce();
  vi.mocked(api)
    .mockResolvedValueOnce(fresh)
    .mockResolvedValueOnce({ ...fresh, name: 'Changed' });
  expect((await updatePage(base, { ...base.values, name: 'Changed' })).saved?.values.ctaType).toBe(
    'CALL',
  );
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/pages/${id}`, {
    method: 'PATCH',
    body: { name: 'Changed' },
    expectedStatus: 200,
  });
});
it('does not confirm activation if native receipt reports a different contact, or contact update changes the related CTA', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce({ ...raw, ctaType: 'CALL', contactPhone: '+19876543210' });
  expect((await updatePage(base, { ...base.values, ctaType: 'CALL' })).check).toBe(true);
  vi.mocked(api)
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce({ ...raw, ctaType: 'CALL', contactPhone: '+19876543210' });
  expect((await updatePage(base, { ...base.values, contactPhone: '+19876543210' })).check).toBe(
    true,
  );
  expect(api).toHaveBeenCalledTimes(4);
});

it('saves only the exact native contact address, retaining multiline and non-ASCII spacing; clear sends empty', async () => {
  const existing = { ...raw, contactAddress: 'Original address' };
  const page = managedPage(existing)!;
  const contactAddress = '\u00a0Unit 2\nSynthetic plaza\u00a0';
  const revised = { ...existing, contactAddress };
  vi.mocked(api).mockResolvedValueOnce(existing).mockResolvedValueOnce(revised);
  expect(
    (await updatePage(page, { ...page.values, contactAddress: '  ' + contactAddress + '  ' })).saved
      ?.values.contactAddress,
  ).toBe(contactAddress);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/pages/${id}`, {
    method: 'PATCH',
    body: { contactAddress },
    expectedStatus: 200,
  });
  vi.mocked(api)
    .mockResolvedValueOnce(revised)
    .mockResolvedValueOnce({ ...existing, contactAddress: null });
  const current = managedPage(revised)!;
  expect(
    (await updatePage(current, { ...current.values, contactAddress: ' \t\n ' })).saved?.values
      .contactAddress,
  ).toBe('');
  expect(api).toHaveBeenNthCalledWith(4, `/api/v1/pages/${id}`, {
    method: 'PATCH',
    body: { contactAddress: '' },
    expectedStatus: 200,
  });
});
it('validates changed address at native 300 UTF-16 boundary without truncating or reading on overflow', async () => {
  const max = '😀'.repeat(150);
  expect(
    (await updatePage(base, { ...base.values, contactAddress: max + 'x' })).fieldErrors
      ?.contactAddress,
  ).toContain('300');
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce({ ...raw, contactAddress: max });
  expect(
    (await updatePage(base, { ...base.values, contactAddress: max })).saved?.values.contactAddress,
  ).toBe(max);
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/pages/${id}`, {
    method: 'PATCH',
    body: { contactAddress: max },
    expectedStatus: 200,
  });
});
it('stale changed address blocks write; unrelated name edit preserves fresh address and legacy absence', async () => {
  expect(base.values.contactAddress).toBe('');
  expect(managedPage({ ...raw, contactAddress: 42 })).toBeNull();
  const fresh = { ...raw, contactAddress: 'Concurrent address' };
  vi.mocked(api).mockResolvedValueOnce(fresh);
  expect((await updatePage(base, { ...base.values, contactAddress: 'New location' })).check).toBe(
    true,
  );
  expect(api).toHaveBeenCalledOnce();
  vi.mocked(api)
    .mockResolvedValueOnce(fresh)
    .mockResolvedValueOnce({ ...fresh, name: 'Revised' });
  const saved = (await updatePage(base, { ...base.values, name: 'Revised' })).saved;
  expect(saved?.values.contactAddress).toBe(fresh.contactAddress);
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/pages/${id}`, {
    method: 'PATCH',
    body: { name: 'Revised' },
    expectedStatus: 200,
  });
});
it('wrong persisted address receipt is unconfirmed, not successful and no retry', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce({ ...raw, contactAddress: 'Different' });
  const result = await updatePage(base, { ...base.values, contactAddress: 'New location' });
  expect(result.check).toBe(true);
  expect(result.saved).toBeUndefined();
  expect(api).toHaveBeenCalledTimes(2);
});
