/** A closed, UI-only breadcrumb. It never grants access or supplies a redirect destination. */
export const ONBOARDING_PEOPLE_ORIGIN = 'onboarding-people';
export const ONBOARDING_PEOPLE_PATH = '/onboarding/people';

export type SearchOrigin = typeof ONBOARDING_PEOPLE_ORIGIN;

export function readSearchOrigin(value: unknown): SearchOrigin | undefined {
  // Repeated query keys arrive as an array; ignore those just like any unknown value.
  return value === ONBOARDING_PEOPLE_ORIGIN ? ONBOARDING_PEOPLE_ORIGIN : undefined;
}

export function searchPath(params: URLSearchParams, origin?: SearchOrigin): string {
  const query = new URLSearchParams(params);
  query.delete('from');
  if (origin === ONBOARDING_PEOPLE_ORIGIN) query.set('from', origin);
  const suffix = query.toString();
  return suffix ? `/search?${suffix}` : '/search';
}
