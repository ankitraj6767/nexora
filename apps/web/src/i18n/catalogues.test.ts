import { describe, expect, it } from 'vitest';
import { CATALOGUES, catalogueFor } from './catalogues';
import { directionFor, uiLocaleFor } from './config';
import { createTranslator } from './translate';

function leafPaths(value: object, prefix = ''): string[] {
  const entries: [string, unknown][] = Object.entries(value);
  return entries.flatMap(([key, child]) => {
    const path = prefix + key;
    if (typeof child === 'string') {
      return [path];
    }
    if (typeof child === 'object' && child !== null) {
      return leafPaths(child, path + '.');
    }
    throw new Error(`Unexpected catalogue value at ${path}`);
  });
}

describe('the catalogue supplied to browser locale hooks', () => {
  it('provides the full set of English lookup and plural paths in Hindi', () => {
    expect(leafPaths(CATALOGUES.hi).sort()).toEqual(leafPaths(CATALOGUES.en).sort());
  });

  it('formats supplied Hindi strings without pulling in English client data', () => {
    const t = createTranslator('hi', catalogueFor('hi'));
    expect(t('nav.home')).toBe('होम');
    expect(t('interests.count', { count: 2, max: 5 })).toBe('5 में से 2 चुने गए।');
  });

  it('keeps an English catalogue and right-to-left direction for unsupported Arabic', () => {
    const locale = uiLocaleFor('ar');
    expect(directionFor('ar')).toBe('rtl');
    expect(createTranslator(locale, catalogueFor(locale))('nav.home')).toBe('Home');
  });
});
