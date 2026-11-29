import { describe, expect, it } from 'vitest';
import { hasConfirmedEmptyGraphSuggestions } from './recommendations';

describe('Discover graph suggestions', () => {
  it('explains a verified empty graph independently of global content', () => {
    expect(hasConfirmedEmptyGraphSuggestions([], [], [])).toBe(true);
    const fallback = { reasonCode: 'FALLBACK_POPULAR' } as const;
    expect(hasConfirmedEmptyGraphSuggestions([fallback], [], [fallback])).toBe(true);
  });

  it('does not claim empty when any suggestion read failed or returned candidates', () => {
    expect(hasConfirmedEmptyGraphSuggestions(null, [], [])).toBe(false);
    expect(hasConfirmedEmptyGraphSuggestions([], null, [])).toBe(false);
    expect(hasConfirmedEmptyGraphSuggestions([], [], null)).toBe(false);
    const candidate = { reasonCode: 'FOLLOWS_YOU' } as const;
    expect(hasConfirmedEmptyGraphSuggestions([candidate], [], [])).toBe(false);
    expect(hasConfirmedEmptyGraphSuggestions([], [candidate], [])).toBe(false);
    expect(hasConfirmedEmptyGraphSuggestions([], [], [candidate])).toBe(false);
  });
});
