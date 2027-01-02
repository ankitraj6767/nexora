import { describe, expect, it } from 'vitest';
import { readSearchParams, type RawSearchParams } from './search-params';

describe('shared search URL parameters', () => {
  it('keeps valid text, selected tab, exact page cursor and the defined filters', () => {
    const params = {
      q: '  monsoon walks  ',
      tab: 'posts',
      cursor: 'signed-fixture-cursor',
      peopleCursor: 'opaque+/?cursor',
      since: '2026-11-01',
      until: '2026-11-20',
      media: 'with',
      sort: 'recent',
      upcoming: 'false',
      verified: 'true',
      kind: 'creator',
    };
    expect(readSearchParams({ ...params, from: 'onboarding-people' })).toEqual(params);
    expect(readSearchParams({ q: '' })).toEqual({ q: '' });
    expect(readSearchParams({ from: ['onboarding-people', 'other'] })).toEqual({});
  });

  it.each([
    'q',
    'tab',
    'cursor',
    'peopleCursor',
    'since',
    'until',
    'media',
    'sort',
    'upcoming',
    'verified',
    'kind',
  ] as const)('rejects repeated %s instead of choosing one value', (field) => {
    const raw: RawSearchParams = { q: 'monsoon walks', [field]: ['one value', 'another'] };
    expect(readSearchParams(raw)).toBeNull();
    expect(readSearchParams({ ...raw, [field]: ['one value', 'one value'] })).toBeNull();
  });
});
