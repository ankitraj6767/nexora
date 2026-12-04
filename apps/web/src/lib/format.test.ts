import { afterEach, describe, expect, it, vi } from 'vitest';
import { relativeTime } from './format';

const clock = Date.parse('2026-12-04T03:00:00Z');
const at = (secondsAgo: number) => new Date(clock - secondsAgo * 1000).toISOString();
const expected = (locale: string) =>
  new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' });

afterEach(() => vi.restoreAllMocks());

describe('relativeTime', () => {
  it.each(['en', 'hi', 'ar', 'fr'])('localizes recent timestamps in %s', (locale) => {
    vi.spyOn(Date, 'now').mockReturnValue(clock);
    expect(relativeTime(at(0), locale)).toBe(expected(locale).format(0, 'second'));
    expect(relativeTime(at(44), locale)).toBe(expected(locale).format(0, 'second'));
  });

  it('keeps future clock skew neutral in the selected language', () => {
    vi.spyOn(Date, 'now').mockReturnValue(clock);
    expect(relativeTime(at(-15), 'hi')).toBe(expected('hi').format(0, 'second'));
  });

  it('keeps the boundary and invalid-time behavior', () => {
    vi.spyOn(Date, 'now').mockReturnValue(clock);
    expect(relativeTime(at(45), 'ar')).toBe(expected('ar').format(-1, 'minute'));
    expect(relativeTime('invalid date', 'hi')).toBe('');
  });
});
