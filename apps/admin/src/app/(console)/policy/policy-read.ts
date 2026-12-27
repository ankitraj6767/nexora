import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';

type ReasonRule = {
  reason: string;
  severity: number;
  slaMinutes: number;
  autoAction: string | null;
  escalation: string | null;
  queue: string;
};
type PolicyView = {
  version: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  reasons: ReasonRule[];
  triageWeights: Record<string, number>;
};
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
const int = (raw: unknown): raw is number =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= -2147483648 && raw <= 2147483647;
const category = (raw: unknown): raw is string =>
  typeof raw === 'string' && /^[A-Z][A-Z0-9_]{0,119}$/.test(raw);
export const POLICY_REASONS = [
  'ACCOUNT_COMPROMISED',
  'ADULT_SEXUAL_CONTENT',
  'ANIMAL_ABUSE',
  'CHILD_SAFETY',
  'CIVIC_INTEGRITY',
  'COORDINATED_INAUTHENTIC_BEHAVIOUR',
  'EATING_DISORDER_PROMOTION',
  'FAKE_ENGAGEMENT',
  'GRAPHIC_VIOLENCE',
  'HARASSMENT_BLOCK_EVASION',
  'HARASSMENT_BRIGADING',
  'HARASSMENT_OR_BULLYING',
  'HATE_SPEECH',
  'HUMAN_EXPLOITATION',
  'IMPERSONATION',
  'INTELLECTUAL_PROPERTY',
  'LEGAL_REMOVAL_REQUEST',
  'MALWARE_OR_PHISHING_LINK',
  'MISINFORMATION_HARMFUL',
  'NON_CONSENSUAL_INTIMATE_IMAGERY',
  'OFF_TOPIC_OR_COMMUNITY_RULE',
  'PLATFORM_MANIPULATION',
  'PRIVACY_VIOLATION',
  'REGULATED_GOODS',
  'SCAM_OR_FRAUD',
  'SELF_HARM_OR_SUICIDE',
  'SEXUAL_SOLICITATION',
  'SOMETHING_ELSE',
  'SPAM',
  'TERRORISM_OR_VIOLENT_EXTREMISM',
  'UNDERAGE_USER',
  'VIOLENT_THREAT',
] as const;
const knownReasons = new Set<string>(POLICY_REASONS);
const optionalCategory = (raw: unknown): raw is string | null | undefined =>
  raw == null || category(raw);
const instant = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(raw);
  if (!m || !Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString().slice(0, 19) !== m[1])
    return null;
  return m[1] + '.' + (m[2] ?? '').padEnd(9, '0') + 'Z';
};
export function policyVersion(raw: string | string[] | undefined): number | undefined | null {
  if (raw === undefined || raw === '') return undefined;
  if (typeof raw !== 'string' || !/^[1-9]\d{0,9}$/.test(raw)) return null;
  const n = Number(raw);
  return int(n) && n > 0 ? n : null;
}
export function checkedPolicy(raw: unknown, selected?: number): PolicyView | null {
  const page = object(raw),
    start = instant(page?.effectiveFrom),
    end = instant(page?.effectiveTo);
  if (
    !page ||
    !int(page.version) ||
    page.version <= 0 ||
    (selected !== undefined && page.version !== selected) ||
    !start ||
    typeof page.effectiveFrom !== 'string' ||
    (page.effectiveTo != null && (!end || end <= start || typeof page.effectiveTo !== 'string')) ||
    !Array.isArray(page.reasons) ||
    page.reasons.length !== knownReasons.size
  )
    return null;
  const reasons: ReasonRule[] = [],
    seen = new Set<string>();
  let prior: ReasonRule | null = null;
  for (const value of page.reasons as unknown[]) {
    const r = object(value);
    if (
      !r ||
      !category(r.reason) ||
      !knownReasons.has(r.reason) ||
      seen.has(r.reason) ||
      !int(r.severity) ||
      r.severity < 1 ||
      r.severity > 5 ||
      !int(r.slaMinutes) ||
      r.slaMinutes < 1 ||
      !category(r.queue) ||
      !optionalCategory(r.autoAction) ||
      !optionalCategory(r.escalation) ||
      (prior &&
        (r.severity > prior.severity ||
          (r.severity === prior.severity && r.reason <= prior.reason)))
    )
      return null;
    const rule: ReasonRule = {
      reason: r.reason,
      severity: r.severity,
      slaMinutes: r.slaMinutes,
      queue: r.queue,
      autoAction: r.autoAction ?? null,
      escalation: r.escalation ?? null,
    };
    reasons.push(rule);
    seen.add(r.reason);
    prior = rule;
  }
  const weights = object(page.triageWeights);
  if (!weights) return null;
  const entries = Object.entries(weights);
  if (
    entries.length > 1000 ||
    entries.some(([k, v]) => !/^[A-Za-z][A-Za-z0-9_]{0,119}$/.test(k) || !int(v))
  )
    return null;
  return {
    version: page.version,
    effectiveFrom: page.effectiveFrom,
    effectiveTo: typeof page.effectiveTo === 'string' ? page.effectiveTo : null,
    reasons,
    triageWeights: Object.fromEntries(entries) as Record<string, number>,
  };
}
export async function readPolicy(version?: number): Promise<Read<PolicyView>> {
  if (version !== undefined && (!int(version) || version < 1))
    return { status: 'error', message: 'Invalid selected policy version.' };
  try {
    const data = checkedPolicy(
      await api<unknown>(
        '/api/v1/moderation/policy' + (version === undefined ? '' : '?version=' + String(version)),
        { expectedStatus: 200, cache: 'no-store' },
      ),
      version,
    );
    return data === null
      ? {
          status: 'error',
          message: 'The server returned an unconfirmed policy version. Try again.',
        }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The policy is unavailable. Try again.' };
  }
}
