import { expect, it } from 'vitest';
import {
  alignedPageGains,
  checkedManagedPages,
  checkedRecentEngagement,
  pageEngagementRate,
} from './overview-receipt';
import type { PageInsights } from '@/lib/types';
const viewer = '00000000-0000-4000-8000-000000000001';
const pageA = '00000000-0000-4000-8000-000000000002';
const pageB = '00000000-0000-4000-8000-000000000003';
const post = {
  id: pageA,
  authorId: viewer,
  isOwn: true,
  state: 'PUBLISHED',
  reactionCount: 3,
  commentCount: 2,
  shareCount: 1,
};
function insight(pageId: string, shift: number, gain: number): PageInsights {
  const from = Date.UTC(2026, 11, 1) + shift * 86_400_000;
  return {
    pageId,
    from: new Date(from).toISOString(),
    to: new Date(from + 30 * 86_400_000).toISOString(),
    followerCount: 4,
    followersGained: gain,
    netGrowthOnly: true,
    series: Array.from({ length: 30 }, (_, i) => ({
      date: new Date(from + i * 86_400_000).toISOString().slice(0, 10),
      gained: i === 0 ? gain : 0,
    })),
  };
}
it('authoritative empty recent list is real zero, page author identity withholding preserved', () => {
  expect(checkedRecentEngagement([], viewer)).toEqual({
    posts: 0,
    reactions: 0,
    comments: 0,
    shares: 0,
  });
  expect(checkedRecentEngagement([post, { ...post, id: pageB, authorId: null }], viewer)).toEqual({
    posts: 2,
    reactions: 6,
    comments: 4,
    shares: 2,
  });
});
it.each(
  [
    null,
    [{ ...post, isOwn: false }],
    [{ ...post, authorId: pageB }],
    [{ ...post, state: 'SCHEDULED' }],
    [post, post],
    [{ ...post, reactionCount: -1 }],
    [
      { ...post, reactionCount: Number.MAX_SAFE_INTEGER },
      { ...post, id: pageB, reactionCount: 1 },
    ],
  ].map((raw) => ({ raw })),
)('malformed or non-own recent list cannot claim measurements %j', ({ raw }) =>
  expect(checkedRecentEngagement(raw, viewer)).toBeNull(),
);
it('managed page receipt retains genuine missing follower counts and prevents duplicate/invalid fanout ids', () => {
  expect(
    checkedManagedPages({
      items: [
        { id: pageA, followerCount: 2 },
        { id: pageB, followerCount: 3 },
      ],
    }),
  ).toEqual({ ids: [pageA, pageB], pageCount: 2, followers: 5 });
  expect(checkedManagedPages({ items: [{ id: pageA }] })).toEqual({
    ids: [pageA],
    pageCount: 1,
    followers: null,
  });
  expect(checkedManagedPages({ items: [{ id: pageA }, { id: pageA }] })).toBeNull();
  expect(checkedManagedPages({ items: [{ id: 'malformed' }] })).toBeNull();
  expect(checkedManagedPages(null)).toBeNull();
  const key = '00000000-0000-4000-8000-00000000000a';
  expect(checkedManagedPages({ items: [{ id: key }, { id: key.toUpperCase() }] })).toBeNull();
});
it('only same UTC window is aggregated, latest window selected if fanout crosses midnight', () => {
  const aligned = alignedPageGains([insight(pageA, 0, 10), insight(pageB, 1, 3), null]);
  expect(aligned?.covered).toBe(1);
  expect(aligned?.points[0]).toEqual({ date: '2026-12-02', value: 3 });
  const same = alignedPageGains([insight(pageA, 1, 2), insight(pageB, 1, 3)]);
  expect(same?.covered).toBe(2);
  expect(same?.points[0]?.value).toBe(5);
  expect(alignedPageGains([null])).toEqual({ covered: 0, points: [] });
  expect(
    alignedPageGains([insight(pageA, 1, Number.MAX_SAFE_INTEGER), insight(pageB, 1, 1)]),
  ).toBeNull();
});

it('page engagement rates require coherent exact native counts, never clamp or invent a zero', () => {
  const base = { reactions: 2, comments: 1, shares: 0, impressions: 2, engagementRate: 1.5 };
  expect(pageEngagementRate(base)).toBe('150.0%');
  expect(pageEngagementRate({ ...base, reactions: 0, comments: 0, engagementRate: 0 })).toBe(
    '0.0%',
  );
  expect(pageEngagementRate({ ...base, impressions: 0, engagementRate: null })).toBe(
    'No impressions',
  );
  expect(pageEngagementRate({ ...base, impressions: 0, engagementRate: undefined })).toBe(
    'No impressions',
  );
  for (const invalid of [
    null,
    { ...base, engagementRate: 1 },
    { ...base, engagementRate: NaN },
    { ...base, engagementRate: -1 },
    { ...base, impressions: 0, engagementRate: 0 },
    { ...base, reactions: Number.MAX_SAFE_INTEGER },
    { ...base, impressions: -2 },
  ])
    expect(pageEngagementRate(invalid)).toBe('Not available');
});
