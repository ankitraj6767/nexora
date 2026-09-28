import { describe, expect, it } from 'vitest';
import en from '@/i18n/messages/en.json';
import { createTranslator } from '@/i18n/translate';
import { feelingLabelKey, postContextLine } from './feelings';

const t = createTranslator('en', en, en);

describe('feelingLabelKey', () => {
  it('maps a catalogue key to its message key', () => {
    expect(feelingLabelKey('GRATEFUL')).toBe('feelings.GRATEFUL');
  });

  it('returns null for a key this build has no label for, rather than printing it raw', () => {
    expect(feelingLabelKey('ADDED_AFTER_THIS_BUILD')).toBeNull();
    expect(feelingLabelKey(undefined)).toBeNull();
    expect(feelingLabelKey('')).toBeNull();
  });

  it('does not treat inherited object properties as catalogue keys', () => {
    expect(feelingLabelKey('toString')).toBeNull();
    expect(feelingLabelKey('__proto__')).toBeNull();
  });
});

describe('postContextLine', () => {
  it('joins the feeling and the place', () => {
    expect(postContextLine(t, { feeling: 'GRATEFUL', locationName: 'Mumbai' })).toBe(
      'feeling grateful · at Mumbai',
    );
  });

  it('prefers the structured location name over the legacy locationName', () => {
    const line = postContextLine(t, {
      locationName: 'Old name',
      location: { name: 'Pune', lat: 18.52, lon: 73.857 },
    });
    expect(line).toBe('at Pune');
  });

  it('leaves out an unknown feeling but keeps the place', () => {
    expect(postContextLine(t, { feeling: 'UNKNOWN_FEELING', locationName: 'Goa' })).toBe('at Goa');
  });

  it('returns null when there is nothing to say', () => {
    expect(postContextLine(t, {})).toBeNull();
    expect(postContextLine(t, { feeling: 'NOPE' })).toBeNull();
  });
});
