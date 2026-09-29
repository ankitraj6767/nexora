import { describe, expect, it } from 'vitest';

import {
  CONTENT_LANGUAGES,
  MAX_CONTENT_LANGUAGES,
  contentLanguageLabel,
  moveItem,
  normaliseContentLanguages,
  primarySubtag,
  sameList,
  toggleContentLanguage,
} from './content-languages';

describe('content languages', () => {
  it('lists forty two-letter codes, each once', () => {
    expect(CONTENT_LANGUAGES).toHaveLength(40);
    expect(new Set(CONTENT_LANGUAGES).size).toBe(CONTENT_LANGUAGES.length);
    for (const code of CONTENT_LANGUAGES) expect(code).toMatch(/^[a-z]{2}$/);
  });

  it('reduces a tag to its primary subtag', () => {
    expect(primarySubtag('hi-IN')).toBe('hi');
    expect(primarySubtag('PT_br')).toBe('pt');
    expect(primarySubtag(' en ')).toBe('en');
  });

  it('normalises like the server: supported only, first kept, at most ten', () => {
    expect(normaliseContentLanguages(['hi-IN', 'xx', 'EN', 'hi'])).toEqual(['hi', 'en']);
    expect(normaliseContentLanguages([...CONTENT_LANGUAGES])).toHaveLength(MAX_CONTENT_LANGUAGES);
  });

  it('toggles, and refuses to grow past the maximum or add an unknown code', () => {
    expect(toggleContentLanguage(['en'], 'hi')).toEqual(['en', 'hi']);
    expect(toggleContentLanguage(['en', 'hi'], 'en')).toEqual(['hi']);
    const full = CONTENT_LANGUAGES.slice(0, MAX_CONTENT_LANGUAGES);
    expect(toggleContentLanguage(full, 'sw')).toEqual(full);
    expect(toggleContentLanguage([], 'xx')).toEqual([]);
  });

  it('moves an item within bounds and ignores a move off either end', () => {
    expect(moveItem(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });

  it('compares lists by order', () => {
    expect(sameList(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameList(['a', 'b'], ['b', 'a'])).toBe(false);
  });

  it('labels a language in the page language and in itself', () => {
    expect(contentLanguageLabel('en', 'en')).toBe('English');
    expect(contentLanguageLabel('hi', 'en')).toContain('Hindi');
  });
});
