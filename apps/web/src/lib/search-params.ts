const SEARCH_FIELDS = [
  'q',
  'tab',
  'cursor',
  'peopleCursor',
  'since',
  'until',
  'media',
  'sort',
  'upcoming',
  'verified',
  'kind',
] as const;
type SearchField = (typeof SEARCH_FIELDS)[number];
export type SearchParams = Partial<Record<SearchField, string>>;

export type RawSearchParams = Partial<Record<SearchField | 'from', string | string[]>>;

export function readSearchParams(raw: RawSearchParams): SearchParams | null {
  const params: SearchParams = {};
  for (const field of SEARCH_FIELDS) {
    const value = raw[field];
    if (value === undefined) continue;
    // Next represents repeated URL keys as arrays. Do not arbitrate between values in a shared link.
    if (typeof value !== 'string') return null;
    params[field] = value;
  }
  return params;
}
