import { describe, expect, it } from 'vitest';
import {
  DATA_SAVER_CHOICES,
  dataSaverActive,
  isDataSaverChoice,
  readDataSaver,
  saveDataRequested,
} from './data-saver';

describe('readDataSaver', () => {
  it('reads each stored choice', () => {
    for (const choice of DATA_SAVER_CHOICES) {
      expect(readDataSaver(choice)).toBe(choice);
    }
  });

  it('defaults to following the browser for a missing or tampered cookie', () => {
    expect(readDataSaver(undefined)).toBe('system');
    expect(readDataSaver('ON')).toBe('system');
    expect(readDataSaver('yes')).toBe('system');
  });

  it('guards the choice type', () => {
    expect(isDataSaverChoice('off')).toBe(true);
    expect(isDataSaverChoice(1)).toBe(false);
  });
});

describe('saveDataRequested', () => {
  it('recognises the Save-Data client hint, case- and whitespace-insensitively', () => {
    expect(saveDataRequested('on')).toBe(true);
    expect(saveDataRequested(' On ')).toBe(true);
  });

  it('treats anything else as not requested', () => {
    expect(saveDataRequested(null)).toBe(false);
    expect(saveDataRequested('off')).toBe(false);
    expect(saveDataRequested('1')).toBe(false);
  });
});

describe('dataSaverActive', () => {
  it.each([
    ['on', false, true],
    ['on', true, true],
    ['off', false, false],
    ['off', true, false],
    ['system', false, false],
    ['system', true, true],
  ] as const)('choice %s with Save-Data %s → %s', (choice, header, expected) => {
    expect(dataSaverActive(choice, header)).toBe(expected);
  });
});
