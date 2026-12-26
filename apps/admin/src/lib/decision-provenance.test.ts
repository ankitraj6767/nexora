import { expect, it } from 'vitest';
import { quarantineProvenance } from './decision-provenance';
const quarantine = {
  action: 'COMMUNITY_QUARANTINE',
  reversed: false,
  requiresConfirmation: true,
  confirmed: true,
};
it('legacy unsupported is explicitly not applied even with historic confirmation signatures', () => {
  expect(quarantineProvenance({ ...quarantine, legacyUnsupportedQuarantine: true })).toEqual({
    label: 'Legacy unsupported — not applied',
    className: 'nx-pill-warning',
  });
});
it.each([
  quarantine,
  { ...quarantine, legacyUnsupportedQuarantine: false, requiresConfirmation: false },
  { ...quarantine, legacyUnsupportedQuarantine: false, confirmed: undefined },
])('missing or contradictory provenance never claims confirmed enforcement %j', (raw) => {
  expect(quarantineProvenance(raw)?.label).toBe('Enforcement not confirmed');
});
it('marker-aware pending and signed second-approval states are distinct, not active enforcement promises', () => {
  expect(
    quarantineProvenance({ ...quarantine, legacyUnsupportedQuarantine: false, confirmed: false })
      ?.label,
  ).toBe('Awaiting second approver');
  expect(quarantineProvenance({ ...quarantine, legacyUnsupportedQuarantine: false })?.label).toBe(
    'Second approval confirmed',
  );
  expect(
    quarantineProvenance({ ...quarantine, legacyUnsupportedQuarantine: false, reversed: true })
      ?.label,
  ).toBe('No active enforcement implied');
});
it('other existing actions keep existing independent history rendering', () => {
  expect(quarantineProvenance({ ...quarantine, action: 'WARNING' })).toBeNull();
});
