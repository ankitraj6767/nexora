import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  grantExpiryOf,
  isUuid,
  isoDate,
  isoInstant,
  looksLikeEmail,
  safeReturnPath,
} from './validate';

describe('isUuid', () => {
  it('accepts a canonical UUID in either case', () => {
    expect(isUuid('0f8fad5b-d9cb-469f-a165-70867728950e')).toBe(true);
    expect(isUuid('0F8FAD5B-D9CB-469F-A165-70867728950E')).toBe(true);
  });
  it('refuses anything that would not be a single path segment id', () => {
    for (const value of [
      '',
      '0f8fad5bd9cb469fa16570867728950e',
      '0f8fad5b-d9cb-469f-a165-70867728950',
      ' 0f8fad5b-d9cb-469f-a165-70867728950e',
      '0f8fad5b-d9cb-469f-a165-70867728950e/..',
      'gf8fad5b-d9cb-469f-a165-70867728950e',
    ]) {
      expect(isUuid(value), value).toBe(false);
    }
  });
  it('refuses null and undefined', () => {
    expect(isUuid(null)).toBe(false);
    expect(isUuid(undefined)).toBe(false);
  });
});

describe('isoInstant', () => {
  it('normalises a parseable value to an ISO instant', () => {
    expect(isoInstant('2025-06-01T12:30:00Z')).toBe('2025-06-01T12:30:00.000Z');
    expect(isoInstant('2025-06-01T12:30:00+05:30')).toBe('2025-06-01T07:00:00.000Z');
  });
  it('returns null for empty, missing or unparseable input', () => {
    expect(isoInstant('')).toBeNull();
    expect(isoInstant(null)).toBeNull();
    expect(isoInstant(undefined)).toBeNull();
    expect(isoInstant('not a date')).toBeNull();
  });
});

describe('isoDate', () => {
  it('accepts a real calendar date, including a leap day', () => {
    expect(isoDate('2025-06-01')).toBe('2025-06-01');
    expect(isoDate('2024-02-29')).toBe('2024-02-29');
  });
  it('refuses a date that only parses by rolling over', () => {
    expect(isoDate('2025-02-29')).toBeNull();
    expect(isoDate('2025-02-30')).toBeNull();
    expect(isoDate('2025-13-01')).toBeNull();
  });
  it('refuses any other shape', () => {
    for (const value of ['', '2025-6-1', '2025-06-01T00:00:00Z', '01-06-2025', ' 2025-06-01']) {
      expect(isoDate(value), value).toBeNull();
    }
    expect(isoDate(null)).toBeNull();
    expect(isoDate(undefined)).toBeNull();
  });
});

describe('grantExpiryOf', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-06-01T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('treats an empty field as no expiry', () => {
    expect(grantExpiryOf('', 365)).toEqual({ expiresAt: undefined });
  });
  it('ends the chosen day at 23:59:59 UTC, so today is still a valid choice', () => {
    expect(grantExpiryOf('2025-06-01', 365)).toEqual({ expiresAt: '2025-06-01T23:59:59.000Z' });
    expect(grantExpiryOf('2025-06-30', 365)).toEqual({ expiresAt: '2025-06-30T23:59:59.000Z' });
  });
  it('refuses a malformed date', () => {
    expect(grantExpiryOf('2025-02-30', 365)).toEqual({
      error: 'Choose an expiry date, or leave it empty for no expiry.',
    });
    expect(grantExpiryOf('tomorrow', 365)).toHaveProperty('error');
  });
  it('refuses a day that has already ended', () => {
    expect(grantExpiryOf('2025-05-31', 365)).toEqual({
      error: 'The expiry has to be in the future.',
    });
  });
  it('enforces the maximum length, measured from now to the end of the chosen day', () => {
    // 364 days and 11:59:59 away: inside a 365-day cap.
    expect(grantExpiryOf('2026-05-31', 365)).toEqual({ expiresAt: '2026-05-31T23:59:59.000Z' });
    // 365 days and 11:59:59 away: past it.
    expect(grantExpiryOf('2026-06-01', 365)).toEqual({
      error: 'A grant can last at most 365 days.',
    });
    expect(grantExpiryOf('2025-06-03', 1)).toEqual({ error: 'A grant can last at most 1 days.' });
  });
});

describe('looksLikeEmail', () => {
  it('accepts an ordinary address within the limit', () => {
    expect(looksLikeEmail('reviewer@example.com', 254)).toBe(true);
    expect(looksLikeEmail('a@b.c', 5)).toBe(true);
  });
  it('enforces the length limit', () => {
    expect(looksLikeEmail('a@b.c', 4)).toBe(false);
    expect(looksLikeEmail('', 254)).toBe(false);
  });
  it('refuses a missing, leading, trailing or repeated @', () => {
    for (const value of ['example.com', '@example.com', 'reviewer@', 'a@b@example.com']) {
      expect(looksLikeEmail(value, 254), value).toBe(false);
    }
  });
  it('needs a dot after the @ and no whitespace anywhere', () => {
    expect(looksLikeEmail('reviewer@localhost', 254)).toBe(false);
    expect(looksLikeEmail('first.last@localhost', 254)).toBe(false);
    expect(looksLikeEmail('re viewer@example.com', 254)).toBe(false);
    expect(looksLikeEmail('reviewer@example.com\n', 254)).toBe(false);
  });
});

describe('safeReturnPath', () => {
  it('keeps an absolute path on this console, with its query', () => {
    expect(safeReturnPath('/')).toBe('/');
    expect(safeReturnPath('/cases/123?tab=notes')).toBe('/cases/123?tab=notes');
  });
  it('refuses protocol-relative and absolute URLs', () => {
    for (const value of [
      '//evil.example',
      '/\\evil.example',
      'https://evil.example',
      'cases/123',
      '',
    ]) {
      expect(safeReturnPath(value), value).toBeNull();
    }
  });
  it('refuses control characters smuggled into the path', () => {
    expect(safeReturnPath('/cases\n/123')).toBeNull();
    expect(safeReturnPath('/cases\t')).toBeNull();
    expect(safeReturnPath('/cases\u007f')).toBeNull();
  });
  it('refuses an overlong path and non-strings', () => {
    expect(safeReturnPath(`/${'a'.repeat(2047)}`)).toHaveLength(2048);
    expect(safeReturnPath(`/${'a'.repeat(2048)}`)).toBeNull();
    expect(safeReturnPath(null)).toBeNull();
    expect(safeReturnPath(undefined)).toBeNull();
  });
});
