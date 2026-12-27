import { isUuid } from './post-receipt';

export type Sigil = '@' | '#';
export type ComposerSuggestion = { value: string; name?: string };
export type SuggestionResult = { items: ComposerSuggestion[]; partial: boolean };
export type ComposerToken = {
  sigil: Sigil;
  query: string;
  start: number;
  end: number;
  text: string;
};
const handles = /^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$/;
const handleQuery = /^[a-zA-Z0-9][a-zA-Z0-9_.]{1,23}$/;
const tag = /^[\p{L}\p{M}\p{N}_]{1,100}$/u;
const tagQuery = /^[\p{L}\p{M}\p{N}_]{2,50}$/u;
const object = (raw: unknown): Record<string, unknown> | null =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
export function validSuggestionQuery(sigil: unknown, query: unknown): query is string {
  if (typeof query !== 'string') return false;
  return sigil === '@'
    ? handleQuery.test(query) && !/[_.]{2}/.test(query)
    : sigil === '#' && tagQuery.test(query) && /\p{L}/u.test(query);
}
export function tokenAt(text: string, start: number, end: number): ComposerToken | null {
  if (!Number.isInteger(start) || start !== end || start < 0 || start > text.length) return null;
  // Only a complete run immediately before the caret; never query an email, URL fragment,
  // selected range or a partially selected token with a suffix still after the caret.
  const before = text.slice(0, start);
  const m = /(^|\s)([@#])([\p{L}\p{M}\p{N}_.]+)$/u.exec(before);
  if (!m || (m[2] !== '@' && m[2] !== '#') || !validSuggestionQuery(m[2], m[3])) return null;
  const sigil = m[2],
    query = m[3];
  const tail = text.slice(start);
  if (sigil === '@' ? /^[a-zA-Z0-9_.]/.test(tail) : /^[\p{L}\p{M}\p{N}_]/u.test(tail)) return null;
  return { sigil, query, start: start - query.length - 1, end: start, text };
}
export function tokenKey(token: ComposerToken | null, owner: string | undefined): string | null {
  return token && isUuid(owner)
    ? JSON.stringify([owner, token.sigil, token.query, token.start, token.end, token.text])
    : null;
}
export function insertSuggestion(
  token: ComposerToken,
  item: ComposerSuggestion,
  maxChars: number,
): { body: string; caret: number } | null {
  if (
    token.sigil === '@'
      ? !handles.test(item.value) || /[_.]{2}/.test(item.value)
      : !tag.test(item.value) || !/\p{L}/u.test(item.value)
  )
    return null;
  const tail = token.text.slice(token.end);
  const insert = token.sigil + item.value + (/^\s/.test(tail) ? '' : ' ');
  const body = token.text.slice(0, token.start) + insert + tail;
  const caret = token.start + insert.length + (tail.startsWith(' ') ? 1 : 0);
  return [...body].length <= maxChars ? { body, caret } : null;
}
export function checkedSuggestions(
  raw: unknown,
  sigil: Sigil,
  query: string,
): SuggestionResult | null {
  if (!validSuggestionQuery(sigil, query)) return null;
  const page = object(raw),
    normalized = query.toLowerCase();
  if (
    !page ||
    !Array.isArray(page.results) ||
    page.results.length > 6 ||
    typeof page.hasMore !== 'boolean' ||
    typeof page.degraded !== 'boolean' ||
    page.nextCursor != null
  )
    return null;
  const items: ComposerSuggestion[] = [],
    ids = new Set<string>(),
    values = new Set<string>();
  for (const value of page.results as unknown[]) {
    const r = object(value);
    if (
      !r ||
      !isUuid(r.id) ||
      ids.has(r.id.toLowerCase()) ||
      !Array.isArray(r.matchedTerms) ||
      r.matchedTerms.length !== 1 ||
      r.matchedTerms[0] !== normalized
    )
      return null;
    ids.add(r.id.toLowerCase());
    let item: ComposerSuggestion;
    if (sigil === '@') {
      if (
        r.type !== 'USER' ||
        typeof r.handle !== 'string' ||
        !handles.test(r.handle) ||
        /[_.]{2}/.test(r.handle) ||
        !r.handle.startsWith(normalized) ||
        (r.title != null &&
          (typeof r.title !== 'string' || !r.title.trim() || r.title.length > 200))
      )
        return null;
      item = { value: r.handle, ...(typeof r.title === 'string' ? { name: r.title } : {}) };
    } else {
      // Hashtag native search may return typo-tolerant matches; matchedTerms binds the exact query.
      if (r.type !== 'HASHTAG' || typeof r.title !== 'string') return null;
      const value = r.title.replace(/^#/, '').toLowerCase();
      if (!tag.test(value) || !/\p{L}/u.test(value)) return null;
      item = { value };
    }
    if (values.has(item.value)) return null;
    values.add(item.value);
    items.push(item);
  }
  return { items, partial: page.degraded || page.hasMore };
}
