import { NextResponse, type NextRequest } from 'next/server';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '@/lib/session';

/**
 * Clears a dead session and sends the user to sign in.
 *
 * A Route Handler because only a handler or an action may write cookies, and the (app) layout — which is
 * where a revoked session is discovered — is a Server Component that can do neither. Without this step the
 * layout redirected to /login, /login saw the stale cookie and redirected back, and the browser gave up with
 * too many redirects.
 *
 * Local only, deliberately: the server already considers the session over, which is how we got here.
 */
export function GET(request: NextRequest) {
  const response = NextResponse.redirect(new URL('/login?expired=1', request.url));
  response.cookies.delete(ACCESS_COOKIE);
  response.cookies.delete(REFRESH_COOKIE);
  return response;
}
