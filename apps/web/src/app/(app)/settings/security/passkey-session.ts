import { createHash } from 'node:crypto';
import { getAccessToken } from '@/lib/session';
import { emailUuid } from './email-receipts';

/**
 * A nonsecret, session-specific stale-view marker. The token is never returned; the API still
 * authenticates the cookie and its owner on every operation. A refresh within this session
 * keeps its sid, whereas a different sign-in retires the marker.
 */
export function passkeyBinding(token: string | undefined, userId: string): string | null {
  if (!token || !emailUuid.test(userId)) return null;
  try {
    const parts = token.split('.');
    const payload = parts[1];
    if (parts.length !== 3 || typeof payload !== 'string' || payload.length > 8192) return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      sub?: unknown;
      sid?: unknown;
    };
    if (claims.sub !== userId || typeof claims.sid !== 'string' || !emailUuid.test(claims.sid))
      return null;
    // This marker is only a comparison, not a substitute for verified token claims.
    return createHash('sha256')
      .update('nexora.passkey.session.v1\0')
      .update(userId)
      .update('\0')
      .update(claims.sid)
      .digest('hex');
  } catch {
    return null;
  }
}

export async function currentPasskeyBinding(userId: string): Promise<string | null> {
  return passkeyBinding(await getAccessToken(), userId);
}
