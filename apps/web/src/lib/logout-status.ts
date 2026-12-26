// Server-only cookie readback. No remote logout or refresh is performed here.
import { getAccessToken, getRefreshToken } from './session';
export type LogoutReview = 'remote' | 'local' | 'both';
export function parseLogoutReview(value: unknown): LogoutReview | null {
  return value === 'remote' || value === 'local' || value === 'both' ? value : null;
}
/** A sign-out can be locally verified even when its remote revocation was not. */
export function logoutPath(remoteConfirmed: boolean, localCleared: boolean): string {
  if (localCleared) return remoteConfirmed ? '/login' : '/login?logout=remote';
  return remoteConfirmed ? '/login?logout=local' : '/login?logout=both';
}
/** Verify both credential cookies, not merely the access cookie used by the app's usual gate. */
export async function localLogoutVerified(): Promise<boolean> {
  try {
    const [access, refresh] = await Promise.all([getAccessToken(), getRefreshToken()]);
    return !access && !refresh;
  } catch {
    return false;
  }
}
