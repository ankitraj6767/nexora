import { NextResponse, type NextRequest } from 'next/server';
import { api, ApiError } from '@/lib/api';
import { isProvider, newAttemptSecrets, redirectUri, saveAttempt, webOrigin } from '@/lib/oauth';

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
  try {
    const authorization = await api<{ authorizationUrl: string; nonce: string }>(
      `/api/v1/auth/oauth/${provider}/authorize`,
      {
        method: 'POST',
        anonymous: true,
        body: {
          redirectUri: redirectUri(origin, provider),
          state: secrets.state,
          codeChallenge: secrets.challenge,
        },
      },
    );
    await saveAttempt({
      provider,
      intent: 'signin',
      state: secrets.state,
      verifier: secrets.verifier,
      nonce: authorization.nonce,
    });
    return NextResponse.redirect(authorization.authorizationUrl);
  } catch (error) {
    const code = error instanceof ApiError ? error.code : 'UNAVAILABLE';
    return NextResponse.redirect(new URL(`/login?oauth=${encodeURIComponent(code)}`, origin));
  }
}
