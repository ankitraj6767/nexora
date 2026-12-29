import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  compactCount,
  exactCount,
  percent,
  relativeTime,
  shortDate,
  shortDateTime,
  shortUtcDate,
} from './format';

/*
 * These helpers format with the runtime's default locale (`Intl.*(undefined, …)`), so expectations are built
 * with the same formatter rather than hardcoding one locale's output. What is under test is the logic around
 * the formatter: clamping, truncation, unit choice, and the fallback for junk input.
 */
const NOW = new Date('2025-06-15T12:00:00Z');
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'narrow' });
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
/** An ISO instant `seconds` from the fixed clock; negative is in the past. */
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000).toISOString();

describe('compactCount', () => {
  it('formats compactly with at most one fraction digit', () => {
    expect(compactCount(1234)).toBe(compact.format(1234));
    expect(compactCount(1_500_000)).toBe(compact.format(1_500_000));
    expect(compactCount(0)).toBe(compact.format(0));
  });
  it('clamps negatives to zero and truncates fractions', () => {
    expect(compactCount(-5)).toBe(compactCount(0));
    expect(compactCount(7.9)).toBe(compactCount(7));
  });
  it('falls back to a dash for missing or non-finite input', () => {
    for (const value of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(compactCount(value), String(value)).toBe('—');
    }
  });
});

describe('exactCount', () => {
  it('groups and truncates without clamping', () => {
    expect(exactCount(1_234_567.9)).toBe(new Intl.NumberFormat().format(1_234_567));
    expect(exactCount(-3.5)).toBe(new Intl.NumberFormat().format(-3));
  });
  it('falls back to a dash for missing or non-finite input', () => {
    for (const value of [null, undefined, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(exactCount(value), String(value)).toBe('—');
    }
  });
});

describe('shortDate and shortDateTime', () => {
  it('return an empty string for missing or unparseable input', () => {
    for (const format of [shortDate, shortDateTime]) {
      expect(format(null)).toBe('');
      expect(format(undefined)).toBe('');
      expect(format('')).toBe('');
      expect(format('not a date')).toBe('');
    }
  });
  it('format a valid instant with the documented options', () => {
    const iso = '2026-08-31T14:05:00Z';
    expect(shortDate(iso)).toBe(
      new Intl.DateTimeFormat(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(new Date(iso)),
    );
    expect(shortDateTime(iso)).toBe(
      new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(iso),
      ),
    );
  });
});

describe('relativeTime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns an empty string for missing or unparseable input', () => {
    expect(relativeTime(null)).toBe('');
    expect(relativeTime(undefined)).toBe('');
    expect(relativeTime('garbage')).toBe('');
  });
  it('says "just now" within 45 seconds either side', () => {
    expect(relativeTime(at(0))).toBe('just now');
    expect(relativeTime(at(-44))).toBe('just now');
    expect(relativeTime(at(44))).toBe('just now');
  });
  it('switches unit at each boundary', () => {
    expect(relativeTime(at(-45))).toBe(rtf.format(-1, 'minute'));
    expect(relativeTime(at(-3599))).toBe(rtf.format(-60, 'minute'));
    expect(relativeTime(at(-3600))).toBe(rtf.format(-1, 'hour'));
    expect(relativeTime(at(-86_400))).toBe(rtf.format(-1, 'day'));
    expect(relativeTime(at(-604_799))).toBe(rtf.format(-7, 'day'));
    expect(relativeTime(at(3 * 3600))).toBe(rtf.format(3, 'hour'));
  });
  it('falls back to an absolute date from a week out', () => {
    expect(relativeTime(at(-604_800))).toBe(shortDate(at(-604_800)));
    expect(relativeTime(at(-37 * 86_400))).toBe(shortDate(at(-37 * 86_400)));
  });
});

describe('percent', () => {
  it('renders a 0..1 fraction with one decimal', () => {
    expect(percent(0)).toBe('0.0%');
    expect(percent(0.1234)).toBe('12.3%');
    expect(percent(1)).toBe('100.0%');
  });
  it('clamps out-of-range fractions', () => {
    expect(percent(-0.2)).toBe('0.0%');
    expect(percent(2)).toBe('100.0%');
  });
  it('falls back to a dash for missing or non-finite input', () => {
    for (const value of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(percent(value), String(value)).toBe('—');
    }
  });
});

describe('shortUtcDate', () => {
  it('preserves the UTC calendar day regardless of the runtime time zone', () => {
    const day = '2026-12-01';
    const expected = new Intl.DateTimeFormat(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(day));
    expect(shortUtcDate(day)).toBe(expected);
  });
  it('never normalizes malformed calendar days or local instants', () => {
    for (const day of [undefined, null, '', '2026-02-30', '2026-12-01T00:00:00Z'])
      expect(shortUtcDate(day)).toBe('');
  });
});
