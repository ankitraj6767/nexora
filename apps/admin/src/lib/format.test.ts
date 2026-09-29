import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accountStatePill,
  compactCount,
  deadlineLabel,
  exactCount,
  humanise,
  relativeTime,
  severityPill,
  shortId,
  shortTimestamp,
  timestamp,
} from './format';

const NOW = new Date('2025-06-01T12:00:00Z');
const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' });
/** An ISO instant `seconds` from the fixed clock; negative is in the past. */
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000).toISOString();

describe('timestamp and shortTimestamp', () => {
  it('fall back to a dash for missing or unparseable input', () => {
    for (const format of [timestamp, shortTimestamp]) {
      expect(format(undefined)).toBe('—');
      expect(format('')).toBe('—');
      expect(format('not a date')).toBe('—');
    }
  });
  it('format a valid instant with the documented options', () => {
    const iso = '2025-06-01T12:34:56Z';
    expect(timestamp(iso)).toBe(
      new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'medium' }).format(
        new Date(iso),
      ),
    );
    expect(shortTimestamp(iso)).toBe(
      new Intl.DateTimeFormat('en', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(iso)),
    );
    // To the second, and with the year, because an audit row is quoted in incident reports.
    expect(timestamp(iso)).toContain('2025');
    expect(shortTimestamp(iso)).not.toContain('2025');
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

  it('falls back to a dash for missing or unparseable input', () => {
    expect(relativeTime(undefined)).toBe('—');
    expect(relativeTime('garbage')).toBe('—');
  });
  it('uses seconds under a minute', () => {
    expect(relativeTime(at(0))).toBe(rtf.format(0, 'second'));
    expect(relativeTime(at(-59))).toBe(rtf.format(-59, 'second'));
  });
  it('switches unit at each boundary', () => {
    expect(relativeTime(at(-60))).toBe(rtf.format(-1, 'minute'));
    expect(relativeTime(at(-3599))).toBe(rtf.format(-60, 'minute'));
    expect(relativeTime(at(-3600))).toBe(rtf.format(-1, 'hour'));
    expect(relativeTime(at(-86_399))).toBe(rtf.format(-24, 'hour'));
    expect(relativeTime(at(-86_400))).toBe(rtf.format(-1, 'day'));
    expect(relativeTime(at(-40 * 86_400))).toBe(rtf.format(-40, 'day'));
  });
  it('is signed, so the future reads differently from the past', () => {
    expect(relativeTime(at(3 * 3600))).toBe(rtf.format(3, 'hour'));
    expect(relativeTime(at(3 * 3600))).not.toBe(relativeTime(at(-3 * 3600)));
  });
});

describe('deadlineLabel', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('marks a passed deadline as overdue', () => {
    expect(deadlineLabel(at(-3 * 3600))).toEqual({
      label: `overdue ${rtf.format(-3, 'hour')}`,
      overdue: true,
    });
  });
  it('marks a future deadline, and one due right now, as not overdue', () => {
    expect(deadlineLabel(at(3 * 3600))).toEqual({
      label: `due ${rtf.format(3, 'hour')}`,
      overdue: false,
    });
    expect(deadlineLabel(at(0)).overdue).toBe(false);
  });
  it('is neutral when there is no deadline', () => {
    expect(deadlineLabel(undefined)).toEqual({ label: '—', overdue: false });
    expect(deadlineLabel('nope')).toEqual({ label: '—', overdue: false });
  });
});

describe('compactCount and exactCount', () => {
  it('format numbers', () => {
    expect(compactCount(0)).toBe('0');
    expect(compactCount(1234)).toBe('1.2K');
    expect(compactCount(1_500_000)).toBe('1.5M');
    expect(exactCount(1_234_567)).toBe('1,234,567');
  });
  it('fall back to a dash for missing or NaN input', () => {
    expect(compactCount(undefined)).toBe('—');
    expect(compactCount(Number.NaN)).toBe('—');
    expect(exactCount(undefined)).toBe('—');
    expect(exactCount(Number.NaN)).toBe('—');
  });
});

describe('accountStatePill', () => {
  it('maps reversible states to a warning and irreversible ones to danger', () => {
    expect(accountStatePill('ACTIVE')).toBe('nx-pill-success');
    expect(accountStatePill('SUSPENDED')).toBe('nx-pill-warning');
    expect(accountStatePill('DELETION_PENDING')).toBe('nx-pill-warning');
    expect(accountStatePill('BANNED')).toBe('nx-pill-danger');
    expect(accountStatePill('DELETED')).toBe('nx-pill-danger');
  });
  it('is neutral for a missing state', () => {
    expect(accountStatePill(undefined)).toBe('nx-pill-neutral');
  });
});

describe('severityPill', () => {
  it('follows the server queue routing: 4 and up danger, 3 warning, below neutral', () => {
    expect(severityPill(5)).toBe('nx-pill-danger');
    expect(severityPill(4)).toBe('nx-pill-danger');
    expect(severityPill(3)).toBe('nx-pill-warning');
    expect(severityPill(2)).toBe('nx-pill-neutral');
    expect(severityPill(0)).toBe('nx-pill-neutral');
    expect(severityPill(undefined)).toBe('nx-pill-neutral');
  });
});

describe('humanise', () => {
  it('turns an enum constant into a sentence-case phrase', () => {
    expect(humanise('HARASSMENT_OR_BULLYING')).toBe('Harassment or bullying');
    expect(humanise('SPAM')).toBe('Spam');
  });
  it('falls back to a dash for an empty or missing value', () => {
    expect(humanise('')).toBe('—');
    expect(humanise(undefined)).toBe('—');
  });
});

describe('shortId', () => {
  it('shortens a UUID to its first eight and last four characters', () => {
    expect(shortId('0f8fad5b-d9cb-469f-a165-70867728950e')).toBe('0f8fad5b…950e');
  });
  it('leaves an id of twelve characters or fewer alone', () => {
    expect(shortId('abcdefghijkl')).toBe('abcdefghijkl');
    expect(shortId('abcdefghijklm')).toBe('abcdefgh…jklm');
  });
  it('falls back to a dash for an empty or missing id', () => {
    expect(shortId('')).toBe('—');
    expect(shortId(undefined)).toBe('—');
  });
});
