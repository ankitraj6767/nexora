import { expect, it } from 'vitest';
import { blockCursor, blockQuery, blockRows, blockNext, BLOCK_LIMIT } from './blocked-cursor';
const hi = '00000000-0000-4000-8000-0000000000ff',
  lo = '00000000-0000-4000-8000-000000000001';
const since = '2026-12-26T01:02:03.123456789Z';
it('retains exact native instant and UUID tie boundary without losing nanoseconds', () => {
  const cursor = blockCursor({ before: since, beforeId: hi });
  expect(cursor).toEqual({ before: since, beforeId: hi });
  if (!cursor || cursor === 'invalid') throw Error('Fixture cursor');
  expect(blockQuery(cursor).get('before')).toBe(since);
  expect(
    blockRows(
      [
        { userId: lo, since },
        { userId: hi, since: '2026-12-26T01:02:03.123456788Z' },
      ],
      cursor,
    ),
  ).toHaveLength(2);
});
it('refuses malformed or incomplete links, invalid dates and duplicate query values', () => {
  for (const query of [
    { before: since },
    { beforeId: lo },
    { before: ['a', 'b'], beforeId: lo },
    { before: '2026-02-30T00:00:00Z', beforeId: lo },
  ]) {
    expect(blockCursor(query)).toBe('invalid');
  }
  expect(blockCursor({})).toBeNull();
});
it('rejects an old backend repeating the first page and malformed/duplicate/unsorted rows', () => {
  const cursor = { before: since, beforeId: lo };
  expect(() => blockRows([{ userId: hi, since }], cursor)).toThrow();
  expect(() =>
    blockRows(
      [
        { userId: hi, since },
        { userId: hi, since },
      ],
      null,
    ),
  ).toThrow();
  expect(() =>
    blockRows(
      [
        { userId: lo, since },
        { userId: hi, since },
      ],
      null,
    ),
  ).toThrow();
  expect(() => blockRows([{ userId: lo, since: 'invalid' }], null)).toThrow();
  expect(blockRows([], cursor)).toEqual([]);
});
it('uses exact last tuple for more only on a full page', () => {
  const rows = Array.from({ length: BLOCK_LIMIT }, (_, i) => ({
    userId: i === BLOCK_LIMIT - 1 ? lo : hi,
    since,
  }));
  expect(blockNext(rows.slice(1))).toBeNull();
  expect(blockNext(rows)).toEqual({ before: since, beforeId: lo });
});
