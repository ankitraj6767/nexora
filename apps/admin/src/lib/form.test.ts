import { describe, expect, it } from 'vitest';
import { formBoolean, formInteger, formString, formStringRaw } from './form';

function formOf(entries: Record<string, string | Blob>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(entries)) {
    data.append(name, value);
  }
  return data;
}

/** A file part under a text field's name — what a hand-crafted multipart post can carry. */
const filePart = new Blob(['payload'], { type: 'text/plain' });

describe('formString', () => {
  it('returns the trimmed text value', () => {
    expect(formString(formOf({ reason: '  spam ring  ' }), 'reason')).toBe('spam ring');
  });
  it('returns an empty string when the field is absent', () => {
    expect(formString(formOf({}), 'reason')).toBe('');
  });
  it('treats a file part as absent rather than coercing it to "[object Object]"', () => {
    expect(formString(formOf({ reason: filePart }), 'reason')).toBe('');
  });
});

describe('formStringRaw', () => {
  it('keeps surrounding whitespace', () => {
    expect(formStringRaw(formOf({ secret: '  pass  ' }), 'secret')).toBe('  pass  ');
  });
  it('returns an empty string for an absent field or a file part', () => {
    expect(formStringRaw(formOf({}), 'secret')).toBe('');
    expect(formStringRaw(formOf({ secret: filePart }), 'secret')).toBe('');
  });
});

describe('formBoolean', () => {
  it('reads the checkbox and boolean spellings as true, case-insensitively', () => {
    for (const value of ['on', 'true', '1', 'ON', ' True ']) {
      expect(formBoolean(formOf({ flag: value }), 'flag'), value).toBe(true);
    }
  });
  it('reads absence, a file part and anything else as false', () => {
    expect(formBoolean(formOf({}), 'flag')).toBe(false);
    expect(formBoolean(formOf({ flag: filePart }), 'flag')).toBe(false);
    for (const value of ['false', '0', 'off', 'yes', '']) {
      expect(formBoolean(formOf({ flag: value }), 'flag'), value).toBe(false);
    }
  });
});

describe('formInteger', () => {
  it('parses a non-negative integer, after trimming', () => {
    expect(formInteger(formOf({ days: '0' }), 'days')).toBe(0);
    expect(formInteger(formOf({ days: ' 12 ' }), 'days')).toBe(12);
    expect(formInteger(formOf({ days: '007' }), 'days')).toBe(7);
  });
  it('returns null rather than 0 for an absent or empty field', () => {
    expect(formInteger(formOf({}), 'days')).toBeNull();
    expect(formInteger(formOf({ days: '' }), 'days')).toBeNull();
    expect(formInteger(formOf({ days: filePart }), 'days')).toBeNull();
  });
  it('refuses what parseInt would silently accept', () => {
    for (const value of ['12abc', '1e5', '-1', '1.5', '0x10', '+3']) {
      expect(formInteger(formOf({ days: value }), 'days'), value).toBeNull();
    }
  });
  it('refuses a value beyond the safe integer range', () => {
    expect(formInteger(formOf({ days: String(Number.MAX_SAFE_INTEGER) }), 'days')).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(formInteger(formOf({ days: '9007199254740993' }), 'days')).toBeNull();
  });
});
