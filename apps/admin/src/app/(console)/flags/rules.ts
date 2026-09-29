import type { FlagRule, FlagRuleDimension, FlagRuleOperator } from '@/lib/types';

/**
 * Targeting-rule vocabulary and the plain-language reading of a rule, shared by the flags page and the editor.
 *
 * Mirrors `FlagRuleValidator` on the server, which is the validator: this exists so the editor can say what is
 * wrong before a round trip, and so a rule reads as a sentence rather than as three enum names.
 */

export const DIMENSIONS: readonly {
  value: FlagRuleDimension;
  label: string;
  operators: readonly FlagRuleOperator[];
  placeholder: string;
  hint: string;
}[] = [
  {
    value: 'USER_ID',
    label: 'Account',
    operators: ['IN', 'NOT_IN'],
    placeholder: 'account ids, one per line',
    hint: 'Account UUIDs, up to 500. The allow-list that works at 0%.',
  },
  {
    value: 'PLATFORM',
    label: 'Platform',
    operators: ['IN', 'NOT_IN'],
    placeholder: 'ios, android, web',
    hint: 'ios, android or web, from the client’s platform header.',
  },
  {
    value: 'COUNTRY',
    label: 'Country',
    operators: ['IN', 'NOT_IN'],
    placeholder: 'IN, BD',
    hint: 'ISO two-letter codes, from the account’s declared country — never a header. An account with no country matches neither IN nor NOT IN.',
  },
  {
    value: 'APP_VERSION',
    label: 'App version',
    operators: ['GTE', 'LT'],
    placeholder: '1.4.0',
    hint: 'One version. “At least” is inclusive, “below” is exclusive. A client that sends no version matches neither.',
  },
  {
    value: 'ROLE',
    label: 'Role',
    operators: ['IN', 'NOT_IN'],
    placeholder: 'MODERATOR, CREATOR',
    hint: 'Roles held right now.',
  },
  {
    value: 'TRUST_LEVEL',
    label: 'Trust level',
    operators: ['IN', 'NOT_IN', 'GTE', 'LT'],
    placeholder: 'T2',
    hint: 'T0 to T3, or TR (restricted, below every threshold).',
  },
  {
    value: 'REGION',
    label: 'Privacy region',
    operators: ['IN', 'NOT_IN'],
    placeholder: 'EU_UK, IN, US_STATE, ROW',
    hint: 'Matches nothing today: the region is not available when flags are evaluated. Kept so existing rules round-trip.',
  },
];

export const OPERATOR_LABELS: Record<FlagRuleOperator, string> = {
  IN: 'is one of',
  NOT_IN: 'is not one of',
  GTE: 'is at least',
  LT: 'is below',
};

export const PLATFORMS = ['ios', 'android', 'web'] as const;
const TRUST_LEVELS = ['T0', 'T1', 'T2', 'T3', 'TR'];
const REGIONS = ['EU_UK', 'IN', 'US_STATE', 'ROW'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `AppVersion.parse`: one to four dot-separated numbers. */
const VERSION = /^\d{1,6}(\.\d{1,6}){0,3}$/;

type DimensionInfo = (typeof DIMENSIONS)[number];

/** For a dimension this build does not know (a newer server): listed as-is, no operator restriction. */
const UNKNOWN_DIMENSION = (value: FlagRuleDimension): DimensionInfo => ({
  value,
  label: value,
  operators: ['IN', 'NOT_IN', 'GTE', 'LT'],
  placeholder: '',
  hint: '',
});

export function dimensionOf(value: FlagRuleDimension): DimensionInfo {
  return DIMENSIONS.find((dimension) => dimension.value === value) ?? UNKNOWN_DIMENSION(value);
}

/** Splits a typed list on commas, spaces and newlines. */
export function splitValues(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

/** The first problem with a rule, or null. The server's check is the one that counts. */
export function ruleProblem(rule: FlagRule): string | null {
  const dimension = dimensionOf(rule.dimension);
  if (!dimension.operators.includes(rule.operator)) {
    return `${dimension.label} can't use “${OPERATOR_LABELS[rule.operator]}”.`;
  }
  if (rule.values.length === 0) {
    return 'Add at least one value.';
  }
  if ((rule.operator === 'GTE' || rule.operator === 'LT') && rule.values.length !== 1) {
    return 'This comparison takes exactly one value.';
  }
  const cap = rule.dimension === 'USER_ID' ? 500 : 250;
  if (rule.values.length > cap) {
    return `At most ${cap} values.`;
  }
  const bad = rule.values.find((value) => {
    switch (rule.dimension) {
      case 'USER_ID':
        return !UUID.test(value);
      case 'PLATFORM':
        return !(PLATFORMS as readonly string[]).includes(value.toLowerCase());
      case 'COUNTRY':
        return !/^[A-Za-z]{2}$/.test(value);
      case 'APP_VERSION':
        return !VERSION.test(value);
      case 'TRUST_LEVEL':
        return !TRUST_LEVELS.includes(value.toUpperCase());
      case 'REGION':
        return !REGIONS.includes(value.toUpperCase());
      case 'ROLE':
        return !/^[A-Za-z_]{2,32}$/.test(value);
    }
  });
  return bad === undefined ? null : `“${bad}” is not a valid ${dimension.label.toLowerCase()}.`;
}

/** “If country is one of IN, BD → on”. */
export function describeRule(rule: FlagRule): string {
  const dimension = dimensionOf(rule.dimension);
  const shown =
    rule.values.length > 5
      ? `${rule.values.slice(0, 5).join(', ')} and ${rule.values.length - 5} more`
      : rule.values.join(', ');
  return `If ${dimension.label.toLowerCase()} ${OPERATOR_LABELS[rule.operator]} ${shown} → ${rule.result ? 'on' : 'off'}`;
}
