type DecisionProvenance = {
  action: string;
  reversed: boolean;
  requiresConfirmation?: boolean;
  confirmed?: boolean;
  legacyUnsupportedQuarantine?: boolean;
};
export type ProvenanceLabel = { label: string; className: string };
/** A past signature on an unsupported quarantine is not enforcement evidence.
 * Missing marker is deliberately unknown, not a default for old server versions.
 */
export function quarantineProvenance(decision: DecisionProvenance): ProvenanceLabel | null {
  if (decision.action !== 'COMMUNITY_QUARANTINE') return null;
  if (decision.legacyUnsupportedQuarantine === true)
    return { label: 'Legacy unsupported — not applied', className: 'nx-pill-warning' };
  if (
    decision.legacyUnsupportedQuarantine !== false ||
    decision.requiresConfirmation !== true ||
    typeof decision.confirmed !== 'boolean'
  )
    return { label: 'Enforcement not confirmed', className: 'nx-pill-warning' };
  if (decision.reversed)
    return { label: 'No active enforcement implied', className: 'nx-pill-neutral' };
  return decision.confirmed
    ? { label: 'Second approval confirmed', className: 'nx-pill-success' }
    : { label: 'Awaiting second approver', className: 'nx-pill-warning' };
}
