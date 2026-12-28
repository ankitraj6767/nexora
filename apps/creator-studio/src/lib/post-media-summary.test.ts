import { expect, it } from 'vitest';
import { readPostMediaSummary } from './post-media-summary';
const a = '00000000-0000-4000-8000-00000000000a';
const b = '00000000-0000-4000-8000-00000000000b';
const c = '00000000-0000-4000-8000-00000000000c';
const ready = { id: a, kind: 'IMAGE', status: 'READY' };
it('only native returned bounded media count and separate exact status, no signed rendition or raw metadata', () => {
  const row = {
    ...ready,
    get renditions(): never {
      throw Error('summary must never access signed renditions');
    },
  };
  const result = readPostMediaSummary([
    row,
    { id: b, kind: 'GIF', status: 'FAILED' },
    { id: c, kind: 'VIDEO', status: 'PROCESSING' },
  ]);
  expect(result).toBe('Media returned: 3 · Ready: 1 · Processing: 1 · Failed: 1');
  expect(result).not.toContain(a);
  expect(readPostMediaSummary([])).toBe('No media returned.');
});
it.each(['PENDING', 'UPLOADED', 'REJECTED'])('native %s separately described', (status) => {
  expect(readPostMediaSummary([{ ...ready, status }])).toBe(
    'Media returned: 1 · ' + status[0] + status.slice(1).toLowerCase() + ': 1',
  );
});
it.each([
  undefined,
  null,
  {},
  [null],
  [{ ...ready, id: 'unknown' }],
  [{ ...ready, kind: 'unknown' }],
  [{ ...ready, status: 'unknown' }],
  [ready, { ...ready, id: a.toUpperCase() }],
  Array(21).fill(ready),
])('unknown/malformed list never reports zero or partial count', (raw) => {
  expect(readPostMediaSummary(raw)).toBe('Media summary unavailable.');
});
