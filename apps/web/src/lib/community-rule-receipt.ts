import type { CommunityRuleView } from './types';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type RuleScope = {
  communityId: string;
  slug: string;
  viewerId: string;
  base: CommunityRuleView[];
};
export type RuleDraft = { title: string; description: string };
export const MAX_COMMUNITY_RULES = 20;
export function ruleDraft(value: RuleDraft): RuleDraft | null {
  if (!value || typeof value.title !== 'string' || typeof value.description !== 'string')
    return null;
  const title = value.title.trim(),
    description = value.description.trim();
  return title && title.length <= 160 && description.length <= 1000 ? { title, description } : null;
}
export function exactRule(value: unknown): CommunityRuleView | null {
  const rule = value as CommunityRuleView | undefined;
  if (
    !rule ||
    typeof rule.id !== 'string' ||
    !UUID.test(rule.id) ||
    !Number.isInteger(rule.sortOrder) ||
    rule.sortOrder < 1 ||
    rule.sortOrder > 32767 ||
    typeof rule.title !== 'string' ||
    !rule.title.trim() ||
    rule.title.length > 160 ||
    (rule.description != null &&
      (typeof rule.description !== 'string' || rule.description.length > 1000))
  )
    return null;
  return {
    id: rule.id,
    sortOrder: rule.sortOrder,
    title: rule.title,
    ...(rule.description ? { description: rule.description } : {}),
  };
}
export function exactRules(value: unknown): CommunityRuleView[] | null {
  if (!Array.isArray(value) || value.length > MAX_COMMUNITY_RULES) return null;
  const result: CommunityRuleView[] = [];
  for (const candidate of value) {
    const rule = exactRule(candidate);
    if (!rule || result.some((r) => r.id === rule.id || r.sortOrder === rule.sortOrder))
      return null;
    result.push(rule);
  }
  return result.sort((a, b) => a.sortOrder - b.sortOrder);
}
export function sameRules(a: CommunityRuleView[] | null, b: CommunityRuleView[] | null): boolean {
  const aa = exactRules(a),
    bb = exactRules(b);
  return aa !== null && bb !== null && JSON.stringify(aa) === JSON.stringify(bb);
}
export function exactRuleReceipt(
  base: CommunityRuleView[],
  raw: unknown,
  draft: RuleDraft,
  target?: CommunityRuleView,
): CommunityRuleView | null {
  const result = exactRule(raw);
  if (result?.title !== draft.title || (result.description ?? '') !== draft.description)
    return null;
  return target
    ? result.id === target.id && result.sortOrder === target.sortOrder
      ? result
      : null
    : !base.some((r) => r.id === result.id || r.sortOrder >= result.sortOrder)
      ? result
      : null;
}
