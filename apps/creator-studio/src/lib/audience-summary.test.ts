import { describe, expect, it } from 'vitest';
import { availableCount, followerRelationships, listedPageAudience } from './audience-summary';

describe('audience summaries', () => {
  it('preserves a known zero but marks absence or an invalid count unavailable', () => {
    expect(availableCount(0)).toBe(0);
    expect(availableCount('0')).toBe(0);
    expect(availableCount('12')).toBe(12);
    for (const value of [undefined, null, '', -1, 1.5, Number.NaN, 'unknown', false]) {
      expect(availableCount(value)).toBeNull();
    }
  });

  it('distinguishes a refused page read from a successful empty list', () => {
    expect(listedPageAudience(null)).toEqual({ pageCount: null, followers: null });
    expect(listedPageAudience({ items: [], totalCount: null })).toEqual({
      pageCount: 0,
      followers: 0,
    });
  });

  it('sums only the returned rows even when the API reports additional pages', () => {
    expect(
      listedPageAudience({
        items: [{ followerCount: 8 }, { followerCount: 2 }],
        nextCursor: 'opaque',
        totalCount: 60,
      }),
    ).toEqual({ pageCount: 2, followers: 10 });
  });

  it('does not report a partial total when a component is unavailable', () => {
    expect(
      listedPageAudience({ items: [{ followerCount: 8 }, { followerCount: Number.NaN }] }),
    ).toEqual({ pageCount: 2, followers: null });
    expect(followerRelationships([10, null])).toBeNull();
    expect(followerRelationships([null, 0])).toBeNull();
    expect(followerRelationships([Number.MAX_SAFE_INTEGER, 1])).toBeNull();
  });

  it('counts follower relationships without guessing whether they belong to unique people', () => {
    expect(followerRelationships([7, 8])).toBe(15);
    expect(followerRelationships([0, 0])).toBe(0);
  });
});
