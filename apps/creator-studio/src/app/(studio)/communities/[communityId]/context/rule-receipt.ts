import { isUuid } from '../../../content/post-receipt';
import { isNativeCommunityName } from '../presentation-receipt';
export const RULE_LIMIT = 20;
export const RULE_TITLE_MAX = 160;
export const RULE_DESCRIPTION_MAX = 1000;
export interface RuleScope {
  actor: string;
  communityId: string;
  role: 'OWNER' | 'MODERATOR';
  slug: string;
}
export interface RuleRow {
  id: string;
  number: number;
  title: string;
  description: string;
}
export type RuleDraft = Pick<RuleRow, 'title' | 'description'>;
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
export function validRuleScope(raw: unknown): raw is RuleScope {
  const s = object(raw);
  return Boolean(
    s &&
      isUuid(s.actor) &&
      isUuid(s.communityId) &&
      (s.role === 'OWNER' || s.role === 'MODERATOR') &&
      typeof s.slug === 'string' &&
      s.slug.trim(),
  );
}
export function checkedRules(raw: unknown): RuleRow[] | null {
  if (!Array.isArray(raw) || raw.length > RULE_LIMIT) return null;
  const result: RuleRow[] = [];
  const ids = new Set<string>();
  let previous = -1;
  for (const value of raw as unknown[]) {
    const row = object(value);
    if (
      !row ||
      !isUuid(row.id) ||
      ids.has(row.id.toLowerCase()) ||
      typeof row.sortOrder !== 'number' ||
      !Number.isInteger(row.sortOrder) ||
      row.sortOrder < 0 ||
      row.sortOrder > 32767 ||
      row.sortOrder < previous ||
      !isNativeCommunityName(row.title) ||
      row.title.length > RULE_TITLE_MAX ||
      (row.description != null &&
        (typeof row.description !== 'string' || row.description.length > RULE_DESCRIPTION_MAX))
    )
      return null;
    ids.add(row.id.toLowerCase());
    previous = row.sortOrder;
    // Preserve native legacy order, gaps and ties without inventing numbers.
    result.push({
      id: row.id,
      number: row.sortOrder,
      title: row.title,
      description: row.description ?? '',
    });
  }
  return result;
}
export function checkedBaseline(raw: unknown): RuleRow[] | null {
  if (!Array.isArray(raw) || raw.length > RULE_LIMIT) return null;
  return checkedRules(
    (raw as unknown[]).map((value) => {
      const r = object(value);
      return r && typeof r.description === 'string'
        ? { id: r.id, sortOrder: r.number, title: r.title, description: r.description }
        : null;
    }),
  );
}
export function sameRule(a: RuleRow, b: RuleRow): boolean {
  return (
    a.id === b.id && a.number === b.number && a.title === b.title && a.description === b.description
  );
}
export function sameRules(a: RuleRow[], b: RuleRow[]): boolean {
  return (
    a.length === b.length &&
    a.every((row, i) => {
      const current = b[i];
      return current !== undefined && sameRule(row, current);
    })
  );
}
function nativeTrim(value: string): string {
  let start = 0,
    end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  return value.slice(start, end);
}
export function normalizedRuleDraft(raw: unknown): RuleDraft | null {
  const r = object(raw);
  if (!r || typeof r.title !== 'string' || typeof r.description !== 'string') return null;
  const title = nativeTrim(r.title),
    description = nativeTrim(r.description);
  if (
    !isNativeCommunityName(title) ||
    title.length > RULE_TITLE_MAX ||
    description.length > RULE_DESCRIPTION_MAX
  )
    return null;
  return { title, description };
}
export function ruleChanges(base: RuleRow, draft: RuleDraft): Partial<RuleDraft> {
  const result: Partial<RuleDraft> = {};
  if (draft.title !== base.title) result.title = draft.title;
  if (draft.description !== base.description) result.description = draft.description;
  return result;
}
export function checkedRuleReceipt(raw: unknown): RuleRow | null {
  return checkedRules([raw])?.[0] ?? null;
}
export function matchesDraft(row: RuleRow, draft: RuleDraft): boolean {
  return row.title === draft.title && row.description === draft.description;
}
