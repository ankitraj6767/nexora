import { describe, expect, it } from 'vitest';
import { normaliseTag, tagHref, tagPath } from './hashtags';

describe('normaliseTag', () => {
  it('strips the # and lower-cases, so #Cycling and #cycling share one page', () => {
    expect(normaliseTag('#Cycling')).toBe('cycling');
    expect(normaliseTag('cycling')).toBe('cycling');
    expect(normaliseTag('  #MixedCase_2  ')).toBe('mixedcase_2');
  });

  it('accepts letters, attached marks and decimal digits in any script', () => {
    expect(normaliseTag('#नमस्ते')).toBe('नमस्ते');
    expect(normaliseTag('#Ünïcödé')).toBe('ünïcödé');
    expect(normaliseTag('#नमस्ते_२०२६')).toBe('नमस्ते_२०२६');
    expect(normaliseTag('#தமிழ்')).toBe('தமிழ்');
    expect(normaliseTag('#Cafe\u0301')).toBe('cafe\u0301');
    expect(normaliseTag('#Café')).toBe('café');
    expect(normaliseTag('#İ')).toBe('i\u0307');
  });

  it('requires a letter and marks attached only to a letter cluster', () => {
    for (const value of [
      '#2026',
      '#२०२६',
      '#_',
      '#\u0301a',
      '#a1\u0301',
      '#a_\u093e',
      '#a\u20dd',
      '#aⅣ',
      '#a²',
    ]) {
      expect(normaliseTag(value)).toBeNull();
    }
    expect(normaliseTag('#a\u0301\u0300_2b\u093e')).toBe('a\u0301\u0300_2b\u093e');
  });

  it('uses native strip boundaries, not ECMAScript trim', () => {
    expect(normaliseTag('\u2003#Tag\u3000')).toBe('tag');
    expect(normaliseTag('\u00a0#Tag')).toBeNull();
    expect(normaliseTag('#Tag\u202f')).toBeNull();
    expect(tagHref('\u00a0#Tag')).toBeNull();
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

  it('caps the raw tag at 100 UTF-16 units before lower-casing', () => {
    expect(normaliseTag(`#${'a'.repeat(100)}`)).toBe('a'.repeat(100));
    expect(normaliseTag(`#${'a'.repeat(101)}`)).toBeNull();
    expect(normaliseTag('𐐨'.repeat(50))).toBe('𐐨'.repeat(50));
    expect(normaliseTag('𐐨'.repeat(50) + 'a')).toBeNull();
    expect(normaliseTag('İ'.repeat(100))).toBe('i\u0307'.repeat(100));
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
