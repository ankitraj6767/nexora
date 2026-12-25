import { describe, expect, it } from 'vitest';
import { filterSettings } from './settings-search';
import { createTranslator } from '@/i18n/translate';
import hi from '@/i18n/messages/hi.json';
import en from '@/i18n/messages/en.json';

const sections = [
  { href: '/settings/security', label: 'Security', description: 'Password and passkeys' },
  { href: '/settings/privacy', label: 'Privacy', description: 'Who can see your posts' },
  { href: '/settings/account', label: 'Account and data', description: 'Download your data' },
  { href: '/settings/language', label: 'भाषा और क्षेत्र', description: 'भाषा और समय क्षेत्र' },
];

describe('search within settings', () => {
  it('restores all sections in original order when the query is clear or whitespace only', () => {
    expect(filterSettings(sections, '')).toEqual(sections);
    expect(filterSettings(sections, ' \n ')).toEqual(sections);
  });

  it('matches words in the translated label and description without changing the destination', () => {
    expect(filterSettings(sections, 'seCURity  Password')).toEqual([sections[0]]);
    expect(filterSettings(sections, 'DOWNLOAD   data')).toEqual([sections[2]]);
    expect(filterSettings(sections, 'भाषा क्षेत्र')).toEqual([sections[3]]);
    expect(filterSettings(sections, 'ＳＥＣＵＲＩＴＹ')).toEqual([sections[0]]);
  });

  it('matches the shipped Hindi labels and descriptions and announces localized counts', () => {
    const t = createTranslator('hi', hi, en);
    const localized = [
      {
        href: '/settings/security',
        label: t('settings.security'),
        description: t('settings.securityDesc'),
      },
      {
        href: '/settings/privacy',
        label: t('settings.privacy'),
        description: t('settings.privacyDesc'),
      },
    ];
    expect(filterSettings(localized, 'पासवर्ड')).toEqual([localized[0]]);
    expect(filterSettings(localized, 'निजता')).toEqual([localized[1]]);
    expect(t('settings.searchResults', { count: 1 })).toBe('1 सेटिंग मिली');
    expect(t('settings.searchEmpty')).toContain('कोई सेटिंग नहीं मिली');
  });

  it('returns an empty result rather than suggesting unrelated controls', () => {
    expect(filterSettings(sections, 'security download')).toEqual([]);
    expect(filterSettings(sections, 'no-such-setting')).toEqual([]);
  });
});
