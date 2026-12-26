import { expect, it } from 'vitest';
import { AnalyticsConsentFloor } from './consent-floor';
import type { QueueSettings } from './queue';
const ownerA: QueueSettings = {
  scope: 'as_' + 'a'.repeat(64),
  signedIn: true,
  consent: 'granted',
  minor: false,
  appVersion: 'fixture',
  locale: 'en',
};
const ownerB = { ...ownerA, scope: 'as_' + 'b'.repeat(64) };
it('deliberate withdrawal survives stale grant or ambiguous save in this document, only for the exact current owner scope', () => {
  const floor = new AnalyticsConsentFloor();
  const message = floor.withdraw(ownerA);
  expect(message).toEqual({ kind: 'analytics-opt-out', scope: ownerA.scope });
  expect(floor.effective(ownerA).consent).toBe('denied');
  expect(floor.effective({ ...ownerA, locale: 'hi' }).consent).toBe('denied');
  expect(floor.effective(ownerB).consent).toBe('granted');
  // A fresh authorized document creates its own floor, not stored account/session identifiers.
  expect(new AnalyticsConsentFloor().effective(ownerA).consent).toBe('granted');
});
it('accepts only a matching same-origin scoped message, never foreign or anonymous/malformed scope', () => {
  const floor = new AnalyticsConsentFloor();
  const message = { kind: 'analytics-opt-out', scope: ownerA.scope };
  expect(floor.receive(message, ownerB)).toBe(false);
  expect(floor.receive({ ...message, more: 'unexpected' }, ownerA)).toBe(false);
  expect(floor.receive({ kind: 'other', scope: ownerA.scope }, ownerA)).toBe(false);
  expect(floor.receive(message, ownerA)).toBe(true);
  expect(floor.effective(ownerA).consent).toBe('denied');
  expect(floor.effective(ownerB).consent).toBe('granted');
  expect(floor.withdraw({ ...ownerA, scope: 'raw-account', signedIn: true })).toBeNull();
  expect(floor.withdraw({ ...ownerA, scope: 'anonymous', signedIn: false })).toBeNull();
});
