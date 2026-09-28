import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  absoluteUrl,
  describe as describeText,
  postIndexable,
  profileIndexable,
  serializeJsonLd,
  siteUrl,
} from './seo';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('siteUrl and absoluteUrl', () => {
  it('uses NEXT_PUBLIC_SITE_URL when it is a valid URL', () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://nexora.example');
    expect(siteUrl().origin).toBe('https://nexora.example');
    expect(absoluteUrl('/p/123')).toBe('https://nexora.example/p/123');
  });

  it('falls back to localhost when unset, blank or malformed, rather than throwing', () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '');
    expect(absoluteUrl('/')).toBe('http://localhost:3000/');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '   ');
    expect(absoluteUrl('/')).toBe('http://localhost:3000/');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'not a url');
    expect(absoluteUrl('/transparency')).toBe('http://localhost:3000/transparency');
  });

  it('resolves a path against the origin, not against a base path', () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://nexora.example/some/base');
    expect(absoluteUrl('/u/nina')).toBe('https://nexora.example/u/nina');
  });
});

describe('describe', () => {
  it('collapses whitespace and returns short text unchanged', () => {
    expect(describeText('  hello \n\n world  ')).toBe('hello world');
  });

  it('returns undefined for empty input', () => {
    expect(describeText('   ')).toBeUndefined();
    expect(describeText(null)).toBeUndefined();
    expect(describeText(undefined)).toBeUndefined();
  });

  it('cuts on a word boundary with an ellipsis, within the limit', () => {
    const result = describeText('one two three four five six seven', 20);
    expect(result).toBe('one two three four…');
    expect(result!.length).toBeLessThanOrEqual(20);
  });

  it('cuts mid-word when the last space is too early to be worth keeping', () => {
    const result = describeText(`a ${'b'.repeat(40)}`, 20);
    expect(result).toBe(`a ${'b'.repeat(17)}…`);
  });
});

describe('serializeJsonLd', () => {
  it('cannot close the script element it is embedded in', () => {
    const out = serializeJsonLd({ body: '</script><script>alert(1)</script>' });
    expect(out).not.toContain('<');
    expect(out).not.toContain('>');
    expect(JSON.parse(out)).toEqual({ body: '</script><script>alert(1)</script>' });
  });

  it('escapes & and the JavaScript line separators while round-tripping', () => {
    const value = { text: 'a & b\u2028c\u2029d' };
    const out = serializeJsonLd(value);
    expect(out).not.toContain('&');
    expect(out).not.toContain('\u2028');
    expect(out).not.toContain('\u2029');
    expect(JSON.parse(out)).toEqual(value);
  });
});

describe('indexability', () => {
  it('indexes a profile only on an explicit true', () => {
    expect(profileIndexable({ indexable: true })).toBe(true);
    expect(profileIndexable({ indexable: false })).toBe(false);
    expect(profileIndexable({ indexable: 'true' })).toBe(false);
    expect(profileIndexable({})).toBe(false);
    expect(profileIndexable(null)).toBe(false);
    expect(profileIndexable(undefined)).toBe(false);
  });

  it('indexes a post only when PUBLIC and its author opted in', () => {
    expect(postIndexable({ audience: 'PUBLIC' }, { indexable: true })).toBe(true);
    expect(postIndexable({ audience: 'PUBLIC' }, { indexable: false })).toBe(false);
    expect(postIndexable({ audience: 'PUBLIC' }, null)).toBe(false);
    expect(postIndexable({ audience: 'FRIENDS' }, { indexable: true })).toBe(false);
    expect(postIndexable({}, { indexable: true })).toBe(false);
  });

  it("indexes a page's public post without an author profile", () => {
    expect(postIndexable({ audience: 'PUBLIC', authorPage: { slug: 'lib' } }, null)).toBe(true);
    expect(postIndexable({ audience: 'FOLLOWERS', authorPage: { slug: 'lib' } }, null)).toBe(false);
  });
});
