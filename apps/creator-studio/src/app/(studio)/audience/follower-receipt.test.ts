import { expect, it } from 'vitest';
import { checkedFollowerSeries, selectedFollowerWindow } from './follower-receipt';
import type { FollowerSeriesDay } from '@/lib/types';
const from = '2026-12-01',
  to = '2026-12-30';
const days: FollowerSeriesDay[] = Array.from({ length: 30 }, (_, i) => ({
  date: new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10),
  gained: 0,
  lost: 0,
  net: 0,
  total: 4,
}));
const complete = { from, to, followers: 4, days };
function withChanges(changes: Record<number, Partial<FollowerSeriesDay>>) {
  return days.map((day, i) => ({ ...day, ...changes[i] }));
}
const missing = {
  ...complete,
  followers: 2,
  days: days.map((day, i) => ({
    ...day,
    ...(i === 29
      ? { gained: 5, net: 5, total: 2 }
      : i === 28
        ? { lost: 10, net: -10, total: undefined }
        : { total: undefined }),
  })),
};
it('exact complete zero movement series is real zero, not unknown', () => {
  expect(checkedFollowerSeries(complete)).toEqual(complete);
});
it('backwards reconstruction checks gained/lost/net and authoritative current total', () => {
  const valid = {
    ...complete,
    followers: 5,
    days: days.map((day, i) => ({
      ...day,
      total: i === 29 ? 5 : i === 28 ? 3 : 4,
      ...(i === 29 ? { gained: 2, net: 2 } : i === 28 ? { lost: 1, net: -1 } : {}),
    })),
  };
  expect(checkedFollowerSeries(valid)).toEqual(valid);
});
it('missing historical prefix stays missing even if arithmetic later recovers, not fabricated zero', () => {
  const result = checkedFollowerSeries(missing);
  expect(result?.days.at(-1)?.total).toBe(2);
  expect(result?.days.slice(0, -1).every((d) => d.total === undefined)).toBe(true);
  expect(
    checkedFollowerSeries({
      ...missing,
      days: missing.days.map((d, i) => (i === 27 ? { ...d, total: 7 } : d)),
    }),
  ).toBeNull();
});
it.each([
  null,
  { ...complete, days: [] },
  { ...complete, to: '2026-12-31' },
  { ...complete, from: '2026-12-02' },
  { ...complete, followers: -1 },
  { ...complete, days: [...days].reverse() },
  { ...complete, days: withChanges({ 1: { date: '2026-12-03' } }) },
  { ...complete, days: withChanges({ 2: { gained: 2, net: 1 } }) },
  { ...complete, days: withChanges({ 3: { lost: -1, net: 1 } }) },
  { ...complete, days: withChanges({ 29: { total: 3 } }) },
  { ...complete, days: withChanges({ 29: { total: undefined } }) },
  { ...complete, days: withChanges({ 0: { total: undefined } }) },
  {
    ...complete,
    days: withChanges({
      1: { gained: Number.MAX_SAFE_INTEGER, net: Number.MAX_SAFE_INTEGER },
      2: { gained: 1, net: 1 },
    }),
  },
])('malformed dates, count arithmetic or invented total cannot render %j', (raw) =>
  expect(checkedFollowerSeries(raw)).toBeNull(),
);

it('only supports explicit singular period options and defaults to 30', () => {
  expect(selectedFollowerWindow(undefined)).toBe(30);
  expect(selectedFollowerWindow('7')).toBe(7);
  expect(selectedFollowerWindow('30')).toBe(30);
  expect(selectedFollowerWindow('90')).toBe(90);
  for (const raw of ['', '01', '91', ['7'], 7]) expect(selectedFollowerWindow(raw)).toBeNull();
});
