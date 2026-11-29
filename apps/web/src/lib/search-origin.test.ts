import { describe, expect, it } from 'vitest';
import {
  ONBOARDING_PEOPLE_ORIGIN,
  ONBOARDING_PEOPLE_PATH,
  readSearchOrigin,
  searchPath,
} from './search-origin';

describe('onboarding search navigation', () => {
  it('recognizes only the fixed context and destination', () => {
    expect(readSearchOrigin('onboarding-people')).toBe(ONBOARDING_PEOPLE_ORIGIN);
    expect(ONBOARDING_PEOPLE_PATH).toBe('/onboarding/people');
    for (const value of [undefined, 'other', '/feed', ['onboarding-people', 'onboarding-people']]) {
      expect(readSearchOrigin(value)).toBeUndefined();
    }
  });

  it('preserves search values without mutating inputs or setting the API query', () => {
    const params = new URLSearchParams({ q: 'hello & दुनिया', tab: 'people' });
    const link = new URL(searchPath(params, ONBOARDING_PEOPLE_ORIGIN), 'https://example.test');
    expect(link.pathname).toBe('/search');
    expect(link.searchParams.get('q')).toBe('hello & दुनिया');
    expect(link.searchParams.get('tab')).toBe('people');
    expect(link.searchParams.get('from')).toBe('onboarding-people');
    expect(params.has('from')).toBe(false);
    expect(searchPath(new URLSearchParams())).toBe('/search');
  });

  it('never copies an unvalidated raw context', () => {
    const params = new URLSearchParams({ from: '/feed' });
    expect(searchPath(params)).toBe('/search');
    expect(searchPath(params, ONBOARDING_PEOPLE_ORIGIN)).toBe('/search?from=onboarding-people');
  });
});
