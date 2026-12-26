import { expect, it } from 'vitest';
import {
  checkedPreference,
  checkedPreferences,
  currentReviewer,
  samePreference,
  WELLBEING_CATEGORIES,
} from './preferences';
const actor = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const other = '00000000-0000-4000-8000-000000000003';
const now = Date.parse('2026-12-26T00:00:00Z');
const row = { preferenceId: id, category: 'GRAPHIC_VIOLENCE', expiresAt: null };
it('exact own current identity and native closed six categories', () => {
  expect(currentReviewer({ userId: actor, isSelf: true })).toBe(actor);
  expect(currentReviewer({ userId: actor, isSelf: false })).toBeNull();
  expect(WELLBEING_CATEGORIES).toHaveLength(6);
  expect(checkedPreferences([row], now)).toEqual([row]);
  expect(checkedPreferences([], now)).toEqual([]);
});
it('indefinite explicit null and active temporary exact; missing/expired/malformed never confirmed', () => {
  expect(checkedPreference(row, now)).toEqual(row);
  const temporary = { ...row, expiresAt: '2026-12-26T01:00:00Z' };
  expect(checkedPreference(temporary, now)).toEqual(temporary);
  expect(checkedPreference({ ...row, expiresAt: undefined }, now)).toBeNull();
  expect(checkedPreference({ ...row, expiresAt: '2026-12-25T23:59:59Z' }, now)).toBeNull();
  expect(checkedPreference({ ...row, expiresAt: '2027-02-30T00:00:00Z' }, now)).toBeNull();
  expect(checkedPreference({ ...row, category: 'SPAM' }, now)).toBeNull();
  expect(checkedPreference({ ...row, preferenceId: 'bad' }, now)).toBeNull();
});
it('duplicate category or generation never accepted; stale generation/expiry not same receipt', () => {
  expect(checkedPreferences([row, { ...row, preferenceId: other }], now)).toBeNull();
  expect(checkedPreferences([row, { ...row, category: 'CHILD_SAFETY' }], now)).toBeNull();
  const a = checkedPreference(row, now)!;
  expect(samePreference(a, { ...a, preferenceId: other })).toBe(false);
  expect(samePreference(a, { ...a, expiresAt: '2026-12-26T01:00:00Z' })).toBe(false);
});
