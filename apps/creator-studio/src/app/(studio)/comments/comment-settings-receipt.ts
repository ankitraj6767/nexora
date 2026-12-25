import type { CommentControls, PrivacyLevel } from '@/lib/types';
const LEVELS: readonly PrivacyLevel[] = [
  'EVERYONE',
  'FOLLOWERS',
  'FRIENDS',
  'FRIENDS_OF_FRIENDS',
  'CLOSE_FRIENDS',
  'NO_ONE',
];
export function privacyLevel(value: unknown): value is PrivacyLevel {
  return typeof value === 'string' && (LEVELS as readonly string[]).includes(value);
}
export function normalizedKeywords(text: string): string[] {
  return [
    ...new Set(
      text
        .split('\n')
        .map((word) => word.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}
export function exactControls(raw: unknown): CommentControls | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (
    !privacyLevel(value.whoCanComment) ||
    !privacyLevel(value.holdForReviewFrom) ||
    !Array.isArray(value.blockedKeywords) ||
    value.blockedKeywords.length > 100
  )
    return null;
  const keywords = value.blockedKeywords as unknown[];
  if (
    !keywords.every(
      (word): word is string =>
        typeof word === 'string' && word.length > 0 && word === word.trim().toLowerCase(),
    )
  )
    return null;
  if (new Set(keywords).size !== keywords.length) return null;
  return {
    whoCanComment: value.whoCanComment,
    holdForReviewFrom: value.holdForReviewFrom,
    blockedKeywords: keywords,
  };
}
export function sameControls(a: CommentControls, b: CommentControls): boolean {
  return (
    a.whoCanComment === b.whoCanComment &&
    a.holdForReviewFrom === b.holdForReviewFrom &&
    a.blockedKeywords.length === b.blockedKeywords.length &&
    a.blockedKeywords.every((keyword, i) => keyword === b.blockedKeywords[i])
  );
}
