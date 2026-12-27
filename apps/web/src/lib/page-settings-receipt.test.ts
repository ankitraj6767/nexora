import { beforeEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '@/lib/api';
import {
  pageSettingsValues,
  planPageSettings,
  exactPageSettingsReceipt,
  requestedPageSettingsPatch,
  confirmedPageSettingsValues,
} from './page-settings-receipt';
import { updatePageSettings } from '@/app/(app)/pages/[pageId]/page-manage-actions';
import type { PageView } from './types';
vi.mock('@/lib/api', async (real) => ({
  ...(await real<typeof import('@/lib/api')>()),
  api: vi.fn(),
}));
vi.mock('@/i18n/server', () => ({ getT: () => Promise.resolve((key: string) => key) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const viewer = '11111111-1111-4111-8111-111111111111',
  pageId = '22222222-2222-4222-8222-222222222222',
  other = '33333333-3333-4333-8333-333333333333';
const page: PageView = {
  id: pageId,
  slug: 'synthetic',
  name: 'Original page',
  category: 'Education',
  description: 'Original description',
  ownerUserId: other,
  contactAddress: 'Old address',
  contactPhone: '+91 1234567890',
  contactEmail: 'synthetic@example.invalid',
  websiteUrl: 'https://example.invalid',
  ctaType: 'LEARN_MORE',
  ctaUrl: 'https://example.invalid/learn',
  viewerRole: 'ADMIN',
  state: 'PUBLISHED',
  verified: false,
  followerCount: 3,
  viewerFollows: false,
  canPublish: true,
  createdAt: '2026-12-25T00:00:00Z',
};
const baseline = pageSettingsValues(page, pageId);
if (!baseline) throw Error('Fixture not exact managed page');
const actor = { userId: viewer },
  strict = { expectedStatus: 200, rejectRedirect: true, noRetry: true },
  unknown = { code: 'PAGE_EDIT_UNCONFIRMED' },
  scope = { code: 'PAGE_EDIT_SCOPE_CHANGED' };
beforeEach(() => vi.resetAllMocks());
it('sparse name edit omits all unrelated fields even with newer current address', () => {
  expect(
    planPageSettings({ ...baseline, contactAddress: 'Concurrent new address' }, baseline, {
      ...baseline,
      name: ' Revised name ',
    }),
  ).toEqual({ kind: 'change', body: { name: 'Revised name' } });
});
it('CTA None sends native explicit empty string, not null, and actual URL clears', () => {
  const draft = { ...baseline, ctaType: '' };
  expect(requestedPageSettingsPatch(baseline, draft)).toEqual({ ctaType: '' });
  expect(
    exactPageSettingsReceipt(
      { ...page, ctaType: undefined, ctaUrl: undefined },
      pageId,
      page.slug,
      { ctaType: '' },
    ),
  ).toMatchObject({ ctaType: '', ctaUrl: '' });
  expect(exactPageSettingsReceipt(page, pageId, page.slug, { ctaType: '' })).toBeNull();
});
it('changing only CTA URL sends current type pair, not independent no-op URL', () => {
  expect(
    requestedPageSettingsPatch(baseline, { ...baseline, ctaUrl: 'https://example.invalid/new' }),
  ).toEqual({ ctaType: 'LEARN_MORE', ctaUrl: 'https://example.invalid/new' });
});
it('same-field concurrent change and current CTA pair change require review without overwrite', () => {
  expect(
    planPageSettings({ ...baseline, name: 'Concurrent name' }, baseline, {
      ...baseline,
      name: 'My draft',
    }),
  ).toEqual({ kind: 'conflict' });
  expect(
    planPageSettings({ ...baseline, ctaUrl: 'https://example.invalid/concurrent' }, baseline, {
      ...baseline,
      ctaType: '',
    }),
  ).toEqual({ kind: 'conflict' });
});
it('effective current CALL contact removal requires explicit valid CTA choice', () => {
  const call = { ...baseline, ctaType: 'CALL', ctaUrl: '' };
  expect(planPageSettings(call, call, { ...call, contactPhone: '' })).toEqual({
    kind: 'invalid',
    fields: { ctaType: 'pages.edit.errors.needsPhone' },
  });
  expect(planPageSettings(call, call, { ...call, contactPhone: '', ctaType: '' })).toEqual({
    kind: 'change',
    body: { contactPhone: '', ctaType: '' },
  });
});
it('newer concurrent CALL dependency is checked even when user only edits contact', () => {
  const newer = { ...baseline, ctaType: 'CALL', ctaUrl: '' };
  expect(planPageSettings(newer, baseline, { ...baseline, contactPhone: '' })).toEqual({
    kind: 'invalid',
    fields: { ctaType: 'pages.edit.errors.needsPhone' },
  });
});
it('unchanged actual settings no write; native role/target/slug mismatch cannot confirm', () => {
  expect(planPageSettings(baseline, baseline, baseline)).toEqual({
    kind: 'unchanged',
    values: baseline,
  });
  expect(
    exactPageSettingsReceipt({ ...page, viewerRole: 'EDITOR' }, pageId, page.slug, {}),
  ).toBeNull();
  expect(exactPageSettingsReceipt({ ...page, slug: 'other' }, pageId, page.slug, {})).toBeNull();
  expect(confirmedPageSettingsValues({ ...baseline, name: 'wrong' }, { name: 'desired' })).toBe(
    false,
  );
});
it('authorized current admin sparse native PATCH200 returns actual concurrent unrelated field', async () => {
  const current = { ...page, contactAddress: 'Concurrent new address' },
    after = { ...current, name: 'Revised name' };
  vi.mocked(api)
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(after);
  expect(
    await updatePageSettings(pageId, viewer, page.slug, baseline, {
      ...baseline,
      name: 'Revised name',
    }),
  ).toEqual({ saved: true, values: pageSettingsValues(after, pageId) });
  expect(api).toHaveBeenNthCalledWith(2, `/api/v1/pages/${pageId}`, strict);
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/pages/${pageId}`, {
    ...strict,
    method: 'PATCH',
    body: { name: 'Revised name' },
  });
});
it('exact explicit CTA clear sends empty and separately confirms cleared pair', async () => {
  const after = { ...page, ctaType: undefined, ctaUrl: undefined };
  vi.mocked(api)
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(after);
  expect(
    await updatePageSettings(pageId, viewer, page.slug, baseline, { ...baseline, ctaType: '' }),
  ).toMatchObject({ saved: true, values: { ctaType: '', ctaUrl: '' } });
  expect(api).toHaveBeenNthCalledWith(3, `/api/v1/pages/${pageId}`, {
    ...strict,
    method: 'PATCH',
    body: { ctaType: '' },
  });
});
it('unknown receipt cannot show saved; retired current actor or lost role produces no write', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce(page)
    .mockResolvedValueOnce(page);
  expect(
    await updatePageSettings(pageId, viewer, page.slug, baseline, { ...baseline, ctaType: '' }),
  ).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(3);
  vi.mocked(api).mockResolvedValueOnce({ userId: other });
  expect(
    await updatePageSettings(pageId, viewer, page.slug, baseline, { ...baseline, name: 'Changed' }),
  ).toEqual(scope);
  expect(api).toHaveBeenCalledTimes(4);
  vi.mocked(api)
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce({ ...page, viewerRole: 'EDITOR' });
  expect(
    await updatePageSettings(pageId, viewer, page.slug, baseline, { ...baseline, name: 'Changed' }),
  ).toEqual(scope);
  expect(api).toHaveBeenCalledTimes(6);
});
it('same field current conflict never PATCHes; lost response stays unknown; explicit native refusal preserved', async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce({ ...page, name: 'Other editor' });
  expect(
    await updatePageSettings(pageId, viewer, page.slug, baseline, { ...baseline, name: 'Changed' }),
  ).toEqual({ code: 'PAGE_EDIT_CONFLICT' });
  expect(api).toHaveBeenCalledTimes(2);
  vi.mocked(api)
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new Error('lost'));
  expect(
    await updatePageSettings(pageId, viewer, page.slug, baseline, { ...baseline, name: 'Changed' }),
  ).toEqual(unknown);
  expect(api).toHaveBeenCalledTimes(5);
  vi.mocked(api)
    .mockResolvedValueOnce(actor)
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new ApiError(403, undefined, 'denied'));
  expect(
    await updatePageSettings(pageId, viewer, page.slug, baseline, { ...baseline, name: 'Changed' }),
  ).toEqual(scope);
});
