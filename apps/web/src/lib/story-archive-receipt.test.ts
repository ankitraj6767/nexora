import { expect, it } from 'vitest';
import {
  appendOwnStoryArchive,
  exactOwnHighlightDetail,
  exactOwnHighlights,
  exactOwnStoryArchive,
} from './story-archive-receipt';
const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const firstId = '33333333-3333-4333-8333-333333333333';
const secondId = '44444444-4444-4444-8444-444444444444';
const highlightId = '55555555-5555-4555-8555-555555555555';
const time = '2026-12-27T00:00:00.123456789Z';
const story = {
  id: firstId,
  authorId: owner,
  kind: 'TEXT',
  audience: 'FRIENDS',
  createdAt: time,
  expiresAt: '2026-12-28T00:00:00Z',
  textBody: 'Synthetic own story',
};
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  totalCount: null,
});
const highlight = {
  id: highlightId,
  ownerId: owner,
  title: 'Fixture highlight',
  audience: 'FOLLOWERS',
  storyCount: 1,
  position: 0,
  createdAt: time,
  updatedAt: time,
  cover: { storyId: firstId, kind: 'TEXT' },
};
it('exact own archive accepts live/expired/archived current native order, explicit empty continuation', () => {
  const current = { ...story, id: secondId, archivedAt: null };
  expect(exactOwnStoryArchive(page([current, story], 'opaque_next'), owner)).toEqual({
    items: [current, story],
    nextCursor: 'opaque_next',
  });
  expect(exactOwnStoryArchive(page([], 'opaque_next'), owner)).toEqual({
    items: [],
    nextCursor: 'opaque_next',
  });
  expect(exactOwnStoryArchive(page([]), owner)).toEqual({ items: [], nextCursor: null });
});
it.each([
  { ...page([story]), items: [{ ...story, authorId: other }] },
  page([story, story]),
  page([story, { ...story, id: secondId }]),
  page([{ ...story, createdAt: 'invalid' }]),
  page([{ ...story, kind: 'UNKNOWN' }]),
  page([{ ...story, media: { status: 'READY', renditions: 'bad' } }]),
  { items: [story] },
  { ...page([story]), totalCount: 1 },
  page([story], 'invalid/cursor'),
  page([story], 'current'),
  page(Array.from({ length: 31 }, () => story)),
])('unavailable malformed/mixed/unsorted/cyclic page is never empty %#', (value) =>
  expect(exactOwnStoryArchive(value, owner, 'current')).toBeNull(),
);
it('across pages receipt exact descending nanosecond and UUID ties without duplicate or inferred end', () => {
  const a =
    exactOwnStoryArchive(page([{ ...story, createdAt: '2026-12-27T00:00:00.123456790Z' }]), owner)
      ?.items ?? [];
  const b = exactOwnStoryArchive(page([{ ...story, id: secondId }]), owner)?.items ?? [];
  expect(appendOwnStoryArchive(a, b)).toHaveLength(2);
  expect(appendOwnStoryArchive(b, a)).toBeNull();
  expect(appendOwnStoryArchive(a, a)).toBeNull();
});
it('own highlight empty valid, detail selected exact owner+id+story count/cover membership', () => {
  expect(exactOwnHighlights([], owner)).toEqual([]);
  expect(exactOwnHighlights([highlight], owner)).toEqual([highlight]);
  expect(exactOwnHighlightDetail({ highlight, stories: [story] }, owner, highlightId)).toEqual({
    highlight,
    stories: [story],
  });
  expect(
    exactOwnHighlightDetail(
      { highlight: { ...highlight, storyCount: 0, cover: null }, stories: [] },
      owner,
      highlightId,
    ),
  ).toEqual({ highlight: { ...highlight, storyCount: 0, cover: null }, stories: [] });
});
it.each([
  { ...highlight, ownerId: other },
  { ...highlight, audience: undefined },
  { ...highlight, position: -1 },
  { ...highlight, storyCount: 101 },
  { ...highlight, title: '' },
])('own list rejects malformed/foreign item %#', (value) =>
  expect(exactOwnHighlights([value], owner)).toBeNull(),
);
it('detail rejects foreign id/story, absent cover proof, duplicate/no matching count and mixed list order', () => {
  expect(
    exactOwnHighlightDetail(
      { highlight, stories: [{ ...story, authorId: other }] },
      owner,
      highlightId,
    ),
  ).toBeNull();
  expect(exactOwnHighlightDetail({ highlight, stories: [story] }, owner, secondId)).toBeNull();
  expect(
    exactOwnHighlightDetail(
      { highlight: { ...highlight, cover: { storyId: secondId, kind: 'TEXT' } }, stories: [story] },
      owner,
      highlightId,
    ),
  ).toBeNull();
  expect(
    exactOwnHighlightDetail({ highlight, stories: [story, story] }, owner, highlightId),
  ).toBeNull();
  expect(exactOwnHighlights([highlight, { ...highlight, id: secondId }], owner)).toBeNull();
});
