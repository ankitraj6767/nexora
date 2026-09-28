import { describe, expect, it, vi } from 'vitest';
import { isInviteToken } from './invite-cookie';

// Only the pure guard is under test. The cookie functions need a request scope, which is what the
// Playwright invite suite covers; mocking `next/headers` (hoisted above the import by Vitest) keeps the
// module from depending on one.
vi.mock('next/headers', () => ({ cookies: vi.fn() }));

describe('isInviteToken', () => {
  it('accepts the API token alphabet up to 64 characters', () => {
    expect(isInviteToken('abcXYZ019_-')).toBe(true);
    expect(isInviteToken('a')).toBe(true);
    expect(isInviteToken('a'.repeat(64))).toBe(true);
  });

  it('refuses a token that is too long or empty', () => {
    expect(isInviteToken('a'.repeat(65))).toBe(false);
    expect(isInviteToken('')).toBe(false);
  });

  it('refuses characters outside the alphabet, including padding and separators', () => {
    for (const value of ['abc=', 'a/b', 'a+b', 'a b', 'a.b', 'ab\n', '../etc', 'tök']) {
      expect(isInviteToken(value), value).toBe(false);
    }
  });

  it('refuses non-strings', () => {
    for (const value of [undefined, null, 42, {}, ['abc']]) {
      expect(isInviteToken(value)).toBe(false);
    }
  });
});
