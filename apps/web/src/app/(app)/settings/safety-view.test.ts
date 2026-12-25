import { expect, it } from 'vitest';
import {
  parseSafetyLimits,
  parseMutedKeywords,
  sameSafetyLimits,
  sameMutedKeyword,
} from './safety-view';
const exact = {
  active: true,
  surfaces: ['COMMENTS'],
  enabledAt: '2026-12-25T10:00:00.123456Z',
  expiresAt: '2026-12-26T10:00:00.123456Z',
  nonFollowers: true,
  recentFollowers: false,
};
const row = { keyword: 'cafe', scope: 'ALL', createdAt: '2026-12-25T10:00:00.123456Z' };
it('does not infer inactive safety state from malformed fields', () => {
  expect(
    parseSafetyLimits({ active: false, surfaces: [], nonFollowers: false, recentFollowers: false }),
  ).not.toBeNull();
  expect(
    parseSafetyLimits({
      active: false,
      surfaces: ['COMMENTS'],
      nonFollowers: false,
      recentFollowers: false,
    }),
  ).toBeNull();
  expect(parseSafetyLimits({ ...exact, surfaces: ['COMMENTS', 'COMMENTS'] })).toBeNull();
  expect(parseSafetyLimits({ ...exact, expiresAt: '2026-12-26T10:00:00.123457Z' })).toBeNull();
});
it('does not compare different durable times at JS millisecond precision', () => {
  const left = parseSafetyLimits(exact)!;
  const right = parseSafetyLimits({
    ...exact,
    enabledAt: '2026-12-25T10:00:00.123457Z',
    expiresAt: '2026-12-26T10:00:00.123457Z',
  })!;
  expect(sameSafetyLimits(left, right)).toBe(false);
});
it('requires complete, unique, typed muted rows', () => {
  expect(parseMutedKeywords([row])).toEqual([row]);
  expect(parseMutedKeywords([row, row])).toBeNull();
  expect(parseMutedKeywords([{ ...row, scope: 'UNKNOWN' }])).toBeNull();
  expect(parseMutedKeywords([{ ...row, expiresAt: '2026-12-24T10:00:00Z' }])).toBeNull();
  expect(
    sameMutedKeyword(
      parseMutedKeywords([row])![0],
      parseMutedKeywords([{ ...row, scope: 'FEED' }])![0],
    ),
  ).toBe(false);
});
