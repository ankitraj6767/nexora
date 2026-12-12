import { describe, expect, it } from 'vitest';

import {
  AutoTranslateBudget,
  TranslationRevisionCache,
  languageDisplayName,
  offersTranslation,
  providerDisplayName,
  readingLanguages,
} from './translation';

describe('readingLanguages', () => {
  it('prefers content languages, as primary subtags, de-duplicated', () => {
    expect(readingLanguages(['hi', 'en-GB', 'EN'], 'ta-IN')).toEqual(['hi', 'en']);
  });

  it('falls back to the app language, then to nothing', () => {
    expect(readingLanguages([], 'hi-IN')).toEqual(['hi']);
    expect(readingLanguages(undefined, undefined)).toEqual([]);
  });
});

describe('offersTranslation', () => {
  it('offers only for a known language the reader does not read', () => {
    expect(offersTranslation('hi', ['en'])).toBe(true);
    expect(offersTranslation('en-US', ['en', 'hi'])).toBe(false);
    expect(offersTranslation('HI', ['hi'])).toBe(false);
  });

  it('offers nothing for an unknown or undetermined language, or with no reading languages', () => {
    expect(offersTranslation(undefined, ['en'])).toBe(false);
    expect(offersTranslation('', ['en'])).toBe(false);
    expect(offersTranslation('und', ['en'])).toBe(false);
    expect(offersTranslation('hi', [])).toBe(false);
  });
});

describe('attribution', () => {
  it('names known providers and passes unknown ones through', () => {
    expect(providerDisplayName('deepl')).toBe('DeepL');
    expect(providerDisplayName('libretranslate')).toBe('LibreTranslate');
    expect(providerDisplayName('acme')).toBe('acme');
    expect(providerDisplayName(null)).toBe('');
  });

  it('names a language in the reader’s language', () => {
    expect(languageDisplayName('hi', 'en')).toBe('Hindi');
    expect(languageDisplayName(null, 'en')).toBe('');
  });
});

describe('AutoTranslateBudget', () => {
  it('stops starting work once the limit is spent', async () => {
    const budget = new AutoTranslateBudget(2, 2);
    expect(await budget.run(() => Promise.resolve(1))).toBe(1);
    expect(await budget.run(() => Promise.resolve(2))).toBe(2);
    expect(await budget.run(() => Promise.resolve(3))).toBeNull();
    expect(budget.remaining).toBe(0);
  });

  it('never runs more than the concurrency at once', async () => {
    const budget = new AutoTranslateBudget(10, 2);
    let active = 0;
    let peak = 0;
    const task = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return true;
    };
    await Promise.all([budget.run(task), budget.run(task), budget.run(task), budget.run(task)]);
    expect(peak).toBe(2);
  });
});

describe('TranslationRevisionCache', () => {
  const translation = (text: string) => ({
    text,
    sourceLanguage: 'hi',
    targetLanguage: 'en',
    provider: 'fixture',
  });

  it('bounds a single edited target to 64 recent exact revisions', () => {
    const cache = new TranslationRevisionCache();
    for (let version = 0; version < 66; version++) {
      cache.set(`POST:same-target:${version}`, translation(`Revision ${version}`));
    }
    expect(cache.get('POST:same-target:0')).toBeUndefined();
    expect(cache.get('POST:same-target:1')).toBeUndefined();
    expect(cache.get('POST:same-target:2')).toEqual(translation('Revision 2'));
    expect(cache.get('POST:same-target:65')).toEqual(translation('Revision 65'));
    expect(cache.get('POST:same-target:66')).toBeUndefined();
  });

  it('keeps a refreshed entry recent without falling back to another revision', () => {
    const cache = new TranslationRevisionCache();
    for (let version = 0; version < 64; version++) {
      cache.set(`COMMENT:same-target:${version}`, translation(`Revision ${version}`));
    }
    cache.set('COMMENT:same-target:0', translation('Latest receipt for exact revision'));
    cache.set('COMMENT:same-target:64', translation('Later comment'));
    expect(cache.get('COMMENT:same-target:0')).toEqual(
      translation('Latest receipt for exact revision'),
    );
    expect(cache.get('COMMENT:same-target:1')).toBeUndefined();
    expect(cache.get('POST:same-target:0')).toBeUndefined();
  });
});
