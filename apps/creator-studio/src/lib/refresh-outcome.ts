/**
 * A refresh is a credential rotation, not an ordinary read. A transient or malformed response
 * does not prove the session has ended; only the API's native SESSION_REVOKED refusal does.
 * Kept free of Next.js APIs so both the edge middleware and the server-side BFF use one contract.
 */
export type RefreshOutcome =
  | { kind: 'refreshed'; tokens: { accessToken: string; refreshToken: string } }
  | { kind: 'revoked' }
  | { kind: 'unavailable' };

export async function readRefreshOutcome(response: Response): Promise<RefreshOutcome> {
  try {
    if (response.status === 401) {
      const body: unknown = await response.json();
      if (
        body &&
        typeof body === 'object' &&
        'error' in body &&
        body.error &&
        typeof body.error === 'object' &&
        'code' in body.error &&
        body.error.code === 'SESSION_REVOKED'
      ) {
        return { kind: 'revoked' };
      }
      return { kind: 'unavailable' };
    }
    if (response.status !== 200) return { kind: 'unavailable' };
    const body: unknown = await response.json();
    if (
      body &&
      typeof body === 'object' &&
      'accessToken' in body &&
      typeof body.accessToken === 'string' &&
      body.accessToken !== '' &&
      'refreshToken' in body &&
      typeof body.refreshToken === 'string' &&
      body.refreshToken !== ''
    ) {
      return {
        kind: 'refreshed',
        tokens: { accessToken: body.accessToken, refreshToken: body.refreshToken },
      };
    }
  } catch {
    // The endpoint may have rotated a token without delivering its receipt. Never mint cookies
    // from an invalid response or turn an unconfirmed rotation into a confirmed sign-out.
  }
  return { kind: 'unavailable' };
}

/** Request-only marker injected by middleware; never accepted as proof of authentication. */
export const REFRESH_UNAVAILABLE_HEADER = 'x-nexora-session-refresh-unavailable';
