import { expect, it } from 'vitest';
import { readPlaceLabel } from './place-read';
import { checkedOwnContent } from './own-post-list';
import { checkedPost } from './[postId]/insights-receipt';
const id = '00000000-0000-4000-8000-000000000001',
  owner = '00000000-0000-4000-8000-000000000002';
const location = { name: 'Synthetic public plaza', lat: 12.345, lon: 98.765 };
const post = {
  id,
  authorId: owner,
  isOwn: true,
  state: 'PUBLISHED',
  pendingApproval: false,
  audience: 'PRIVATE',
  body: 'Synthetic post',
  kind: 'TEXT',
  createdAt: '2026-12-25T12:00:00Z',
  reactionCount: 0,
  commentCount: 0,
  shareCount: 0,
  media: [],
  location,
};
it('exact own/current authorized projection contains name and no coordinates or unrelated fields', () => {
  expect(readPlaceLabel(location)).toBe('Place: Synthetic public plaza');
  const list = checkedOwnContent([post], owner, false),
    detail = checkedPost(post, id);
  expect(list?.[0]?.placeLabel).toBe('Place: Synthetic public plaza');
  expect(detail?.placeLabel).toBe('Place: Synthetic public plaza');
  for (const value of [list, detail]) {
    expect(JSON.stringify(value)).not.toContain('12.345');
    expect(JSON.stringify(value)).not.toContain('98.765');
  }
  expect(checkedOwnContent([post], id, false)).toBeNull();
  expect(checkedPost(post, owner)).toBeNull();
});
it('native name-only, coordinates-only and absent remain distinct', () => {
  expect(readPlaceLabel({ name: 'Synthetic public plaza', lat: null, lon: null })).toBe(
    'Place: Synthetic public plaza',
  );
  expect(readPlaceLabel({ lat: 12.345, lon: 98.765 })).toBe(
    'A location is attached; coordinates are not shown here.',
  );
  expect(readPlaceLabel(undefined)).toBeUndefined();
  expect(readPlaceLabel(null)).toBeUndefined();
});
it.each([
  {},
  { name: 'Synthetic plaza', lat: 12.345 },
  { name: 'Synthetic plaza', lat: 300, lon: 10 },
  { name: 'x'.repeat(161) },
  { name: '\n' },
  { name: 10 },
  { lat: '12', lon: 5 },
])('malformed native location is unavailable without raw fields %j', (value) => {
  expect(readPlaceLabel(value)).toBe('Place details could not be confirmed.');
});
