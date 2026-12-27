import { expect, it, vi } from 'vitest';
import {
  checkedDraft,
  createDraft,
  draftStorageKey,
  readDraft,
  saveDraft,
  restoredTime,
} from './draft-storage';
const owner = '00000000-0000-4000-8000-000000000001';
const asset = '00000000-0000-4000-8000-000000000002';
const d = {
  body: 'Synthetic private draft',
  audience: 'PRIVATE',
  authorPageId: '',
  scheduling: false,
  when: '',
  scheduledFor: '',
  media: [{ assetId: asset, kind: 'IMAGE' }],
  reviewRequired: true,
};
it('strict owner scope and canonical minimal metadata', () => {
  expect(draftStorageKey('invalid')).toBeNull();
  expect(draftStorageKey(owner)).not.toBe(draftStorageKey(asset));
  expect(
    checkedDraft({
      ...d,
      media: [
        {
          ...d.media[0],
          thumbnail: 'https://example.invalid/signed',
          sourceCursor: 'synthetic-cursor',
        },
      ],
    }),
  ).toEqual(d);
});
it.each([
  { audience: 'UNKNOWN' },
  { authorPageId: 'invalid' },
  { reviewRequired: 'true' },
  { when: '2027-02-31T12:00' },
  { scheduledFor: 'invalid' },
  { body: 'x'.repeat(20001) },
  { media: [d.media[0], d.media[0]] },
])('rejects invalid storage without partial fallback %j', (delta) =>
  expect(checkedDraft({ ...d, ...delta })).toBeNull(),
);
it('stores absolute selected schedule, not a silent immediate post', () => {
  const draft = createDraft('synthetic', 'PRIVATE', '', true, '2027-01-01T12:00', [], false);
  if (!draft) throw Error('fixture schedule');
  expect(draft.scheduledFor).toMatch(/Z$/);
  expect(restoredTime(draft)).toEqual({ when: '2027-01-01T12:00', requiresReview: false });
});
it('storage disabled or malformed cannot invent empty or save success', () => {
  expect(readDraft(null, 'synthetic')).toEqual({ status: 'unavailable' });
  expect(saveDraft(null, 'synthetic', checkedDraft(d))).toBe(false);
  const store = {
    getItem: vi.fn().mockReturnValue('{invalid'),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  };
  expect(readDraft(store, 'synthetic')).toEqual({ status: 'invalid' });
  expect(store.removeItem).not.toHaveBeenCalled();
});
it('write revalidates and whitelists before serialization, including pending marker', () => {
  const store = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
  const extra = { ...d, media: [{ ...d.media[0], thumbnail: 'https://example.invalid/signed' }] };
  expect(saveDraft(store, 'synthetic', checkedDraft(extra))).toBe(true);
  expect(store.setItem).toHaveBeenCalledWith('synthetic', JSON.stringify(d));
});

it('preserves deliberate attachment order in the minimal owner draft, without rendition or cursor', () => {
  const media = [
    { assetId: asset, kind: 'IMAGE' as const, sourceCursor: 'synthetic-cursor' },
    { assetId: owner, kind: 'VIDEO' as const, sourceCursor: null },
  ];
  const draft = createDraft('Synthetic', 'PRIVATE', '', false, '', [media[1]!, media[0]!], false);
  expect(draft?.media).toEqual([
    { assetId: owner, kind: 'VIDEO' },
    { assetId: asset, kind: 'IMAGE' },
  ]);
  const storage = {
    getItem: vi.fn().mockReturnValue(JSON.stringify(draft)),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  };
  expect(readDraft(storage, 'synthetic')).toEqual({ status: 'ready', draft });
});
