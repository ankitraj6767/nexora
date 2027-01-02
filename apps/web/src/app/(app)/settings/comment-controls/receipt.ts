export const LEVELS = [
  'EVERYONE',
  'FOLLOWERS',
  'FRIENDS',
  'FRIENDS_OF_FRIENDS',
  'CLOSE_FRIENDS',
  'NO_ONE',
] as const;
export type Level = (typeof LEVELS)[number];
export type Controls = {
  whoCanComment: Level;
  holdForReviewFrom: Level;
  blockedKeywords: string[];
};
export type Changes = Partial<Controls>;
export function level(value: unknown): value is Level {
  return typeof value === 'string' && (LEVELS as readonly string[]).includes(value);
}
// Java String.strip/isBlank uses Character.isWhitespace (not ECMAScript trim: NBSP is retained).
function javaWhitespace(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    (code >= 0x1c && code <= 0x20) ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x2006) ||
    (code >= 0x2008 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x205f ||
    code === 0x3000
  );
}
export function normalizePhrase(value: string): string {
  let from = 0,
    to = value.length;
  while (from < to && javaWhitespace(value.charCodeAt(from))) from++;
  while (to > from && javaWhitespace(value.charCodeAt(to - 1))) to--;
  return value.slice(from, to).toLowerCase();
}
export function normalizedKeywords(phrases: string[]): string[] {
  return [...new Set(phrases.map(normalizePhrase).filter(Boolean))];
}
export function exactControls(raw: unknown): Controls | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    !level(r.whoCanComment) ||
    !level(r.holdForReviewFrom) ||
    !Array.isArray(r.blockedKeywords) ||
    r.blockedKeywords.length > 100
  )
    return null;
  const words = r.blockedKeywords as unknown[];
  if (
    !words.every(
      (word): word is string =>
        typeof word === 'string' && word !== '' && word === normalizePhrase(word),
    ) ||
    new Set(words).size !== words.length
  )
    return null;
  return {
    whoCanComment: r.whoCanComment,
    holdForReviewFrom: r.holdForReviewFrom,
    blockedKeywords: words,
  };
}
function sameKeywords(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((word, i) => word === right[i]);
}
export function changedControls(baseline: Controls, draft: Controls): Changes {
  return {
    ...(baseline.whoCanComment !== draft.whoCanComment
      ? { whoCanComment: draft.whoCanComment }
      : {}),
    ...(baseline.holdForReviewFrom !== draft.holdForReviewFrom
      ? { holdForReviewFrom: draft.holdForReviewFrom }
      : {}),
    ...(!sameKeywords(baseline.blockedKeywords, draft.blockedKeywords)
      ? { blockedKeywords: draft.blockedKeywords }
      : {}),
  };
}
export function matchesChanges(current: Controls, changes: Changes): boolean {
  return (
    (changes.whoCanComment === undefined || current.whoCanComment === changes.whoCanComment) &&
    (changes.holdForReviewFrom === undefined ||
      current.holdForReviewFrom === changes.holdForReviewFrom) &&
    (changes.blockedKeywords === undefined ||
      sameKeywords(current.blockedKeywords, changes.blockedKeywords))
  );
}
export function changedBaseline(baseline: Controls, changes: Changes): Changes {
  return {
    ...(changes.whoCanComment !== undefined ? { whoCanComment: baseline.whoCanComment } : {}),
    ...(changes.holdForReviewFrom !== undefined
      ? { holdForReviewFrom: baseline.holdForReviewFrom }
      : {}),
    ...(changes.blockedKeywords !== undefined ? { blockedKeywords: baseline.blockedKeywords } : {}),
  };
}
export function reviewLevels(current: Level, draft: Level): Level[] {
  const levels: Level[] = ['NO_ONE', 'FOLLOWERS', 'FRIENDS', 'FRIENDS_OF_FRIENDS', 'CLOSE_FRIENDS'];
  if (current === 'EVERYONE' || draft === 'EVERYONE') levels.push('EVERYONE');
  return levels;
}
