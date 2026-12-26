import { NextResponse, type NextRequest } from 'next/server';
import { api, ApiError } from '@/lib/api';
import { completeLoginJson } from '@/lib/login-receipts';
import { readLinkAuthorization } from '@/lib/oauth-link-receipts';
import {
  isProvider,
  newAttemptSecrets,
  redirectUri,
  saveSigninAttempt,
  webOrigin,
} from '@/lib/oauth';

/**
 * `GET /oauth/google/start` — begins "Continue with Google/Apple".
 *
 * A plain link target rather than a Server Action, so the button works before (or without) JavaScript. Asks the
 * API for the provider URL (which records a single-use nonce), keeps state + PKCE verifier + nonce in an httpOnly
 * cookie, and sends the browser to the provider.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const { provider } = await params;
  const origin = webOrigin(request.nextUrl.origin);
  if (!isProvider(provider)) {
    return NextResponse.redirect(new URL('/login', origin));
  }

  const secrets = newAttemptSecrets();
  const redirect = redirectUri(origin, provider);
  const started = Date.now();
  try {
    let whole = false;
    const authorization = await api<unknown>(`/api/v1/auth/oauth/${provider}/authorize`, {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeLoginJson(headers);
      },
      body: {
        redirectUri: redirect,
        state: secrets.state,
        codeChallenge: secrets.challenge,
      },
    });
    // The same native authorization contract is used for login and owned linking.
    // Provider origin, nonce/state, PKCE, return URI and expiry must all match before
    // persisting the pending attempt or navigating away from Nexora.
    const receipt = whole
      ? readLinkAuthorization(
          authorization,
          provider,
          redirect,
          secrets.state,
          secrets.challenge,
          started,
          Date.now(),
        )
      : null;
    if (!receipt) return NextResponse.redirect(new URL('/login?oauth=OAUTH_FAILED', origin));
    const saved = await saveSigninAttempt(
      {
        provider,
        intent: 'signin',
        state: secrets.state,
        verifier: secrets.verifier,
        nonce: receipt.nonce,
      },
      receipt.expiresAt,
    );
    if (!saved) return NextResponse.redirect(new URL('/login?oauth=SESSION_NOT_PERSISTED', origin));
    return NextResponse.redirect(receipt.authorizationUrl);
  } catch (error) {
    const code = error instanceof ApiError ? error.code : 'UNAVAILABLE';
    return NextResponse.redirect(new URL(`/login?oauth=${encodeURIComponent(code)}`, origin));
  }
}
