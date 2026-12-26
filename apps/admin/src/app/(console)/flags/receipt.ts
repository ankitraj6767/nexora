import type {
  FlagView,
  FlagRule,
  FlagRules,
  FlagRuleDimension,
  FlagRuleOperator,
} from '@/lib/types';

export const FLAG_KEY = /^[a-z0-9][a-z0-9.-]{0,99}$/;
export const RULE_LIMITS = { rules: 50, accountIds: 500, values: 250 } as const;
export const RULE_DIMENSIONS: readonly FlagRuleDimension[] = [
  'USER_ID',
  'PLATFORM',
  'COUNTRY',
  'APP_VERSION',
  'ROLE',
  'TRUST_LEVEL',
  'REGION',
];
export const RULE_OPERATORS: readonly FlagRuleOperator[] = ['IN', 'NOT_IN', 'GTE', 'LT'];
export function flagView(raw: unknown): FlagView | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as FlagView;
  if (
    typeof v.key !== 'string' ||
    !FLAG_KEY.test(v.key) ||
    !['RELEASE', 'KILL_SWITCH', 'EXPERIMENT', 'PERMISSION'].includes(v.type) ||
    typeof v.enabled !== 'boolean' ||
    typeof v.killSwitch !== 'boolean' ||
    (v.type === 'KILL_SWITCH' && !v.killSwitch) ||
    !Number.isInteger(v.rolloutPercent) ||
    v.rolloutPercent < 0 ||
    v.rolloutPercent > 100 ||
    !Number.isInteger(v.ruleCount) ||
    v.ruleCount < 0 ||
    v.ruleCount > RULE_LIMITS.rules ||
    v.fullyRolledOut !== (v.enabled && v.rolloutPercent === 100 && v.ruleCount === 0)
  )
    return null;
  return {
    key: v.key,
    type: v.type,
    enabled: v.enabled,
    rolloutPercent: v.rolloutPercent,
    killSwitch: v.killSwitch,
    ruleCount: v.ruleCount,
    fullyRolledOut: v.fullyRolledOut,
  };
}
export function flagFromList(raw: unknown, key: string): FlagView | null {
  if (!Array.isArray(raw)) return null;
  const values: unknown[] = raw;
  const exact = values.filter(
    (v) => v !== null && typeof v === 'object' && (v as { key?: unknown }).key === key,
  );
  return exact.length === 1 ? flagView(exact[0]) : null;
}
export function sameFlag(a: FlagView, b: FlagView): boolean {
  return (
    a.key === b.key &&
    a.type === b.type &&
    a.killSwitch === b.killSwitch &&
    a.enabled === b.enabled &&
    a.rolloutPercent === b.rolloutPercent &&
    a.ruleCount === b.ruleCount &&
    a.fullyRolledOut === b.fullyRolledOut
  );
}
export function exactRollout(
  receipt: FlagView,
  prior: FlagView,
  enabled: boolean,
  percent: number,
): boolean {
  return (
    receipt.key === prior.key &&
    receipt.type === prior.type &&
    receipt.killSwitch === prior.killSwitch &&
    receipt.enabled === enabled &&
    receipt.rolloutPercent === percent &&
    receipt.ruleCount === prior.ruleCount
  );
}
function ruleView(raw: unknown): FlagRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as FlagRule;
  if (
    !RULE_DIMENSIONS.includes(r.dimension) ||
    !RULE_OPERATORS.includes(r.operator) ||
    typeof r.result !== 'boolean' ||
    !Array.isArray(r.values) ||
    r.values.length === 0 ||
    r.values.length > (r.dimension === 'USER_ID' ? RULE_LIMITS.accountIds : RULE_LIMITS.values) ||
    r.values.some((v) => typeof v !== 'string' || !v.trim() || v.length > 64)
  )
    return null;
  return { dimension: r.dimension, operator: r.operator, values: [...r.values], result: r.result };
}
export function ruleList(raw: unknown): FlagRule[] | null {
  if (!Array.isArray(raw) || raw.length > RULE_LIMITS.rules) return null;
  const result: FlagRule[] = [];
  for (const item of raw) {
    const rule = ruleView(item);
    if (!rule) return null;
    result.push(rule);
  }
  return result;
}
export function rulesView(raw: unknown, flag: FlagView): FlagRules | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as FlagRules;
  const rules = ruleList(r.rules);
  if (r.flagKey !== flag.key || r.evaluable !== (flag.type !== 'KILL_SWITCH') || !rules)
    return null;
  return { flagKey: r.flagKey, evaluable: r.evaluable, rules };
}
export function sameRules(a: FlagRule[], b: FlagRule[]): boolean {
  return (
    a.length === b.length &&
    a.every((r, i) => {
      const other = b[i];
      return (
        other?.dimension === r.dimension &&
        r.operator === other.operator &&
        r.result === other.result &&
        r.values.length === other.values.length &&
        r.values.every((value, j) => value === other.values[j])
      );
    })
  );
}
/** Mirror the server's accepted rule representation, not its authorization or validation. */
export function canonicalRules(rules: FlagRule[]): FlagRule[] {
  return rules.map((r) => ({
    ...r,
    values: [
      ...new Set(
        r.values.map((raw) => {
          const value = raw.trim();
          return r.dimension === 'USER_ID'
            ? value.toLowerCase()
            : r.dimension === 'APP_VERSION'
              ? value
              : value.toUpperCase();
        }),
      ),
    ],
  }));
}
