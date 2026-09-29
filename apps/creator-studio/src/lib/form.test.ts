import { describe, expect, it } from 'vitest';
import { formBoolean, formString, formStringRaw } from './form';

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
    expect(formString(formOf({ slug: '  my-page  ' }), 'slug')).toBe('my-page');
  });
  it('returns an empty string when the field is absent', () => {
    expect(formString(formOf({}), 'slug')).toBe('');
  });
  it('treats a file part as absent rather than coercing it to "[object Object]"', () => {
    expect(formString(formOf({ slug: filePart }), 'slug')).toBe('');
  });
});

describe('formStringRaw', () => {
  it('keeps surrounding whitespace', () => {
    expect(formStringRaw(formOf({ password: '  pass  ' }), 'password')).toBe('  pass  ');
  });
  it('returns an empty string for an absent field or a file part', () => {
    expect(formStringRaw(formOf({}), 'password')).toBe('');
    expect(formStringRaw(formOf({ password: filePart }), 'password')).toBe('');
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
