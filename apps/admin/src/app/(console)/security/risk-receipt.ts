import type { AccountRisk, RiskOverride, TrustLevel } from '@/lib/types';
import { isUuid } from '@/lib/validate';

export const TRUST_LEVELS: readonly TrustLevel[] = ['T0', 'T1', 'T2', 'T3', 'TR'];
export type RiskTarget = Pick<
  AccountRisk,
  | 'userId'
  | 'score'
  | 'computedLevel'
  | 'effectiveLevel'
  | 'signalCount'
  | 'stale'
  | 'computedAt'
  | 'override'
>;
function instant(raw: unknown): raw is string {
  return typeof raw === 'string' && Number.isFinite(Date.parse(raw));
}
function overrideView(raw: unknown): RiskOverride | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as RiskOverride;
  return TRUST_LEVELS.includes(o.trustLevel) &&
    typeof o.reason === 'string' &&
    isUuid(o.setBy) &&
    instant(o.createdAt) &&
    instant(o.expiresAt) &&
    Date.parse(o.expiresAt) > Date.parse(o.createdAt) &&
    (o.previousLevel == null || TRUST_LEVELS.includes(o.previousLevel))
    ? {
        trustLevel: o.trustLevel,
        reason: o.reason,
        setBy: o.setBy,
        createdAt: o.createdAt,
        expiresAt: o.expiresAt,
        previousLevel: o.previousLevel,
      }
    : null;
}
export function riskView(raw: unknown): RiskTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const risk = raw as RiskTarget;
  if (
    !isUuid(risk.userId) ||
    !Number.isInteger(risk.score) ||
    risk.score < 0 ||
    risk.score > 100 ||
    !TRUST_LEVELS.includes(risk.computedLevel) ||
    !TRUST_LEVELS.includes(risk.effectiveLevel) ||
    !Number.isSafeInteger(risk.signalCount) ||
    risk.signalCount < 0 ||
    typeof risk.stale !== 'boolean' ||
    !instant(risk.computedAt)
  )
    return null;
  const override = overrideView(risk.override);
  if (risk.override != null && !override) return null;
  if (risk.effectiveLevel !== (override?.trustLevel ?? risk.computedLevel)) return null;
  // Factor details and thresholds are not needed for a trust mutation receipt.
  return {
    userId: risk.userId,
    score: risk.score,
    computedLevel: risk.computedLevel,
    effectiveLevel: risk.effectiveLevel,
    signalCount: risk.signalCount,
    stale: risk.stale,
    computedAt: risk.computedAt,
    override: override ?? undefined,
  };
}
function sameOverride(a: RiskOverride | undefined, b: RiskOverride | undefined): boolean {
  if (!a || !b) return !a && !b;
  return (
    a.trustLevel === b.trustLevel &&
    a.reason === b.reason &&
    a.setBy === b.setBy &&
    a.createdAt === b.createdAt &&
    a.expiresAt === b.expiresAt &&
    (a.previousLevel ?? null) === (b.previousLevel ?? null)
  );
}
export function currentRisk(raw: unknown, displayed: RiskTarget): RiskTarget | null {
  const risk = riskView(raw);
  return risk?.userId === displayed.userId &&
    instant(risk.computedAt) &&
    instant(displayed.computedAt) &&
    Date.parse(risk.computedAt) >= Date.parse(displayed.computedAt)
    ? risk
    : null;
}
export function exactRiskPreflight(raw: unknown, displayed: RiskTarget): RiskTarget | null {
  const risk = currentRisk(raw, displayed);
  return risk?.score === displayed.score &&
    risk.computedLevel === displayed.computedLevel &&
    risk.effectiveLevel === displayed.effectiveLevel &&
    risk.signalCount === displayed.signalCount &&
    risk.stale === displayed.stale &&
    risk.computedAt === displayed.computedAt &&
    sameOverride(risk.override, displayed.override)
    ? risk
    : null;
}
export function exactPin(
  raw: unknown,
  displayed: RiskTarget,
  actor: string,
  level: TrustLevel,
  expiry: string,
  reason: string,
): RiskTarget | null {
  const risk = currentRisk(raw, displayed);
  const override = risk?.override;
  return risk &&
    override?.setBy === actor &&
    override.trustLevel === level &&
    risk.effectiveLevel === level &&
    override.reason === reason &&
    Date.parse(override.expiresAt) === Date.parse(expiry) &&
    override.previousLevel === displayed.effectiveLevel &&
    (!displayed.override ||
      (override.createdAt !== displayed.override.createdAt &&
        Date.parse(override.createdAt) >= Date.parse(displayed.override.createdAt)))
    ? risk
    : null;
}
export function exactClear(raw: unknown, displayed: RiskTarget): RiskTarget | null {
  const risk = currentRisk(raw, displayed);
  return risk && displayed.override && !risk.override && risk.effectiveLevel === risk.computedLevel
    ? risk
    : null;
}
export function exactRecompute(raw: unknown, displayed: RiskTarget): RiskTarget | null {
  const risk = currentRisk(raw, displayed);
  return risk && risk.computedAt !== displayed.computedAt ? risk : null;
}
