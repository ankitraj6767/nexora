import { createHash } from 'node:crypto';
import { isUuid } from './catalogue';

/**
 * Nonsecret, session-specific stale-view marker. This is not authentication: the backend
 * still verifies the actual access token. Neither raw identity claim nor token goes to the
 * browser queue. A refreshed token in the same session produces the same marker.
 * null means malformed/unavailable and must not collect or forward analytics.
 */
export function analyticsScope(token: string | undefined): string | null {
  if (!token) return 'anonymous';
  try {
    const parts = token.split('.');
    const payload = parts[1];
    if (parts.length !== 3 || !payload || payload.length > 8192) return null;
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (
      !claims ||
      typeof claims !== 'object' ||
      !('sub' in claims) ||
      !('sid' in claims) ||
      !isUuid(claims.sub) ||
      !isUuid(claims.sid)
    )
      return null;
    return (
      'as_' +
      createHash('sha256')
        .update('analytics-session-scope-v1\0')
        .update(claims.sub)
        .update('\0')
        .update(claims.sid)
        .digest('hex')
    );
  } catch {
    return null;
  }
}
