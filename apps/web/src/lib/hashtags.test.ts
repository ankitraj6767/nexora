import { describe, expect, it } from 'vitest';
import { normaliseTag, tagHref, tagPath } from './hashtags';

describe('normaliseTag', () => {
  it('strips the # and lower-cases, so #Cycling and #cycling share one page', () => {
    expect(normaliseTag('#Cycling')).toBe('cycling');
    expect(normaliseTag('cycling')).toBe('cycling');
    expect(normaliseTag('  #MixedCase_2  ')).toBe('mixedcase_2');
  });

  it('accepts letters, marks and digits in any script', () => {
    expect(normaliseTag('#नमस्ते')).toBe('नमस्ते');
    expect(normaliseTag('#Ünïcödé')).toBe('ünïcödé');
    expect(normaliseTag('#2026')).toBe('2026');
  });

  it('refuses punctuation, spaces and empty input', () => {
    expect(normaliseTag('#not-a-tag')).toBeNull();
    expect(normaliseTag('#two words')).toBeNull();
    expect(normaliseTag('#')).toBeNull();
    expect(normaliseTag('')).toBeNull();
    expect(normaliseTag(null)).toBeNull();
    expect(normaliseTag(undefined)).toBeNull();
  });

  it('strips only one leading #', () => {
    expect(normaliseTag('##double')).toBeNull();
  });

  it('caps a tag at 100 characters', () => {
    expect(normaliseTag(`#${'a'.repeat(100)}`)).toBe('a'.repeat(100));
    expect(normaliseTag(`#${'a'.repeat(101)}`)).toBeNull();
  });
});

describe('tagHref', () => {
  it('links a hashtag term to its tag page', () => {
    expect(tagHref('#Cycling')).toBe('/tags/cycling');
  });

  it('returns null for a plain trending word, which is not a hashtag', () => {
    expect(tagHref('cycling')).toBeNull();
    expect(tagHref(undefined)).toBeNull();
  });

  it('returns null for a # term that is not a usable tag', () => {
    expect(tagHref('#no-way')).toBeNull();
  });

  it('percent-encodes a non-Latin tag', () => {
    expect(tagHref('#नमस्ते')).toBe(`/tags/${encodeURIComponent('नमस्ते')}`);
  });
});

describe('tagPath', () => {
  it('normalises a known tag with or without its #', () => {
    expect(tagPath('#Cycling')).toBe('/tags/cycling');
    expect(tagPath('cycling')).toBe('/tags/cycling');
  });

  it('still builds an encoded path for a value the normaliser refuses', () => {
    expect(tagPath('#a b')).toBe('/tags/a%20b');
  });
});
