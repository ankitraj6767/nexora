import { describe, expect, it } from 'vitest';

import {
  LINK_LABEL_MAX,
  formatBirthday,
  isValidProfileUrl,
  linkDisplay,
  linkProblems,
  linksToSave,
} from './profile-links';

describe('profile links', () => {
  it('accepts what PublicWebUrls accepts', () => {
    expect(isValidProfileUrl('https://example.com/shop')).toBe(true);
    expect(isValidProfileUrl(' http://blog.example.in ')).toBe(true);
  });

  it.each([
    'example.com',
    'javascript:alert(1)',
    'ftp://example.com',
    'https://localhost',
    'https://bank.example@evil.example/',
    'https://exa mple.com',
    'mailto:a@example.com',
    `https://example.com/${'a'.repeat(490)}`,
  ])('refuses %s', (url) => {
    expect(isValidProfileUrl(url)).toBe(false);
  });

  it('reports the first problem per row and ignores empty rows', () => {
    expect(
      linkProblems([
        { url: '', label: '' },
        { url: '', label: 'Shop' },
        { url: 'example.com' },
        { url: 'https://a.example' },
        { url: 'https://A.example' },
        { url: 'https://b.example', label: 'x'.repeat(LINK_LABEL_MAX + 1) },
        { url: 'https://c.example', label: '😀'.repeat(LINK_LABEL_MAX) },
      ]),
    ).toEqual([
      undefined,
      'required',
      'invalid',
      undefined,
      'duplicate',
      'labelTooLong',
      undefined,
    ]);
  });

  it('sends trimmed rows, dropping empty ones and blank labels', () => {
    expect(
      linksToSave([
        { url: ' https://a.example ', label: '  ' },
        { url: '', label: '' },
        { url: 'https://b.example', label: ' Blog ' },
      ]),
    ).toEqual([{ url: 'https://a.example' }, { url: 'https://b.example', label: 'Blog' }]);
  });

  it('shows the label, or the address without its scheme', () => {
    expect(linkDisplay({ url: 'https://example.com/', label: 'Shop' })).toBe('Shop');
    expect(linkDisplay({ url: 'https://example.com/' })).toBe('example.com');
  });
});

describe('formatBirthday', () => {
  it('formats month and day, with the year only when present', () => {
    expect(formatBirthday({ month: 7, day: 4 }, 'en-GB')).toBe('4 July');
    expect(formatBirthday({ month: 7, day: 4, year: 1990 }, 'en-GB')).toBe('4 July 1990');
  });

  it('can show 29 February without a year', () => {
    expect(formatBirthday({ month: 2, day: 29 }, 'en-GB')).toBe('29 February');
  });
});
