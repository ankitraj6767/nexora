import { expect, it } from 'vitest';
import { samePersistedTransitionTime } from './persisted-transition-time';
const base = '2026-12-27T22:56:38';
it.each([
  [base + '.327415048Z', base + '.327415Z'],
  [base + '.552001786Z', base + '.552002Z'],
  [base + '.123456499Z', base + '.123456Z'],
  [base + '.123456500Z', base + '.123457Z'],
  [base + '.999999500Z', '2026-12-27T22:56:39Z'],
  ['2026-12-31T23:59:59.999999500Z', '2027-01-01T00:00:00Z'],
  [base + '.123456000Z', base + '.123456Z'],
  [base + 'Z', base + '.000Z'],
  [null, null],
])('matches only exact durable PG rounding %s → %s', (a, b) =>
  expect(samePersistedTransitionTime(a, b)).toBe(true),
);
it.each([
  [base + '.327415048Z', base + '.327416Z'],
  [base + '.552001786Z', base + '.552001Z'],
  [base + '.123456500Z', base + '.123456Z'],
  [base + '.999999500Z', '2026-12-27T22:56:39.000001Z'],
  [base + '.123456789Z', base + '.123456788Z'],
  [base + '.000Z', null],
  [null, base + '.000Z'],
  ['2026-02-31T00:00:00Z', '2026-02-31T00:00:00Z'],
])('does not accept an adjacent microsecond, wrong null or malformed time %s → %s', (a, b) =>
  expect(samePersistedTransitionTime(a, b)).toBe(false),
);
