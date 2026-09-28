import { describe, expect, it } from 'vitest';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import { categoryLabel, formatCell, formatDay, formatDuration, isReportId } from './transparency';

const t = createTranslator('en', en, en);

describe('formatCell', () => {
  it('groups the digits of a count for the locale', () => {
    expect(formatCell(1234567, 'en-US')).toBe('1,234,567');
    expect(formatCell(1234567, 'en-IN')).toBe('12,34,567');
    expect(formatCell(0, 'en-US')).toBe('0');
  });

  it('passes the suppression marker through verbatim', () => {
    expect(formatCell('<10', 'en-US')).toBe('<10');
  });

  it('renders a dash for a missing cell', () => {
    expect(formatCell(undefined, 'en-US')).toBe('—');
    expect(formatCell(null, 'en-US')).toBe('—');
    expect(formatCell('', 'en-US')).toBe('—');
  });
});

describe('categoryLabel', () => {
  it('uses the catalogue label for a known category', () => {
    expect(categoryLabel(t, 'reason', 'CHILD_SAFETY')).toBe(en.transparency.reason.CHILD_SAFETY);
  });

  it('labels UNKNOWN (a null in the database) with the shared message', () => {
    expect(categoryLabel(t, 'source', 'UNKNOWN')).toBe(en.transparency.unknown);
  });

  it('sentence-cases a category the catalogue does not name, rather than hiding the row', () => {
    expect(categoryLabel(t, 'action', 'RETIRED_ACTION_KIND')).toBe('Retired action kind');
  });

  it('does not look a category up in the wrong dimension', () => {
    expect(categoryLabel(t, 'outcome', 'CHILD_SAFETY')).toBe('Child safety');
  });
});

describe('formatDay', () => {
  it('formats the UTC calendar day, not the local one', () => {
    expect(formatDay('2026-01-01', 'en-US')).toBe('January 1, 2026');
  });

  it('returns the input unchanged when it is not a date', () => {
    expect(formatDay('not-a-day', 'en-US')).toBe('not-a-day');
  });
});

describe('formatDuration', () => {
  it('uses minutes under an hour', () => {
    expect(formatDuration(90, 'en-US')).toBe('1.5 minutes');
  });

  it('uses hours under two days', () => {
    expect(formatDuration(3 * 3600, 'en-US')).toBe('3 hours');
    expect(formatDuration(47 * 3600, 'en-US')).toBe('47 hours');
  });

  it('uses days from two days', () => {
    expect(formatDuration(48 * 3600, 'en-US')).toBe('2 days');
    expect(formatDuration(3.25 * 86_400, 'en-US')).toBe('3.3 days');
  });
});

describe('isReportId', () => {
  it('accepts a UUID in either case', () => {
    expect(isReportId('0f8fad5b-d9cb-469f-a165-70867728950e')).toBe(true);
    expect(isReportId('0F8FAD5B-D9CB-469F-A165-70867728950E')).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isReportId('latest')).toBe(false);
    expect(isReportId('0f8fad5b-d9cb-469f-a165-70867728950')).toBe(false);
    expect(isReportId(' 0f8fad5b-d9cb-469f-a165-70867728950e')).toBe(false);
  });
});
