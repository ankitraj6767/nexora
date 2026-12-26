import { isUuid } from '@/lib/validate';
export const WELLBEING_CATEGORIES = [
  'CHILD_SAFETY',
  'GRAPHIC_VIOLENCE',
  'NON_CONSENSUAL_INTIMATE_IMAGERY',
  'ANIMAL_ABUSE',
  'SELF_HARM_OR_SUICIDE',
  'TERRORISM_OR_VIOLENT_EXTREMISM',
] as const;
export type Category = (typeof WELLBEING_CATEGORIES)[number];
export const CATEGORY_LABELS: Record<Category, string> = {
  CHILD_SAFETY: 'Child safety',
  GRAPHIC_VIOLENCE: 'Graphic violence',
  NON_CONSENSUAL_INTIMATE_IMAGERY: 'Non-consensual intimate imagery',
  ANIMAL_ABUSE: 'Animal abuse',
  SELF_HARM_OR_SUICIDE: 'Self-harm or suicide',
  TERRORISM_OR_VIOLENT_EXTREMISM: 'Terrorism or violent extremism',
};
export interface Preference {
  preferenceId: string;
  category: Category;
  expiresAt: string | null;
}
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function uuid(raw: unknown): raw is string {
  return typeof raw === 'string' && isUuid(raw);
}
export function category(raw: unknown): raw is Category {
  return typeof raw === 'string' && (WELLBEING_CATEGORIES as readonly string[]).includes(raw);
}
export function currentReviewer(raw: unknown): string | null {
  const me = object(raw);
  return me?.isSelf === true && uuid(me.userId) ? me.userId : null;
}
function futureInstant(raw: unknown, now: number): raw is string {
  return (
    typeof raw === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(raw) &&
    Date.parse(raw) > now &&
    new Date(raw).toISOString().slice(0, 19) === raw.slice(0, 19)
  );
}
export function checkedPreference(raw: unknown, now = Date.now()): Preference | null {
  const row = object(raw);
  if (
    !row ||
    !uuid(row.preferenceId) ||
    !category(row.category) ||
    (row.expiresAt !== null && !futureInstant(row.expiresAt, now))
  )
    return null;
  return { preferenceId: row.preferenceId, category: row.category, expiresAt: row.expiresAt };
}
export function checkedPreferences(raw: unknown, now = Date.now()): Preference[] | null {
  if (!Array.isArray(raw) || raw.length > WELLBEING_CATEGORIES.length) return null;
  const rows: Preference[] = [];
  const categories = new Set<Category>();
  const ids = new Set<string>();
  for (const value of raw as unknown[]) {
    const row = checkedPreference(value, now);
    if (!row || categories.has(row.category) || ids.has(row.preferenceId.toLowerCase()))
      return null;
    rows.push(row);
    categories.add(row.category);
    ids.add(row.preferenceId.toLowerCase());
  }
  return rows;
}
export function samePreference(a: Preference, b: Preference): boolean {
  return (
    a.category === b.category && a.preferenceId === b.preferenceId && a.expiresAt === b.expiresAt
  );
}
