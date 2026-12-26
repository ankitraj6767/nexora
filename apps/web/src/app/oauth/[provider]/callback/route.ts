import { NextResponse, type NextRequest } from 'next/server';
import { api, ApiError } from '@/lib/api';
import { applyLoginOutcome } from '@/lib/login-outcome';
import { queueAnalyticsEvent } from '@/lib/analytics/pending';
import {
  hasAttempt,
  isProvider,
  redirectUri,
  savePendingSignup,
  takeAttempt,
  webOrigin,
  type OAuthProviderSlug,
} from '@/lib/oauth';
import { completeLoginJson, confirmedLoginReceipt } from '@/lib/login-receipts';
import { confirmedOAuthSignup } from '@/lib/oauth-signin-receipts';
import { confirmedLink } from '@/lib/oauth-link-receipts';
import { verifyCurrentStepUpScope } from '@/app/(app)/settings/security/step-up-actions';

/**
 * The provider's return leg, for both intents.
 *
 * Google returns with a `GET`. Apple, because we ask for name and email, returns with a cross-site `POST`
 * (`response_mode=form_post`) — and a `SameSite=Lax` cookie is not sent on a cross-site POST, so the attempt cookie
 * is missing on that first request. Rather than weakening the cookie to `SameSite=None`, the first POST answers
 * with a page that re-posts the same fields to this URL from our own origin, where the cookie is sent.
 */

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const search = request.nextUrl.searchParams;
  return complete(request, (await context.params).provider, {
    code: search.get('code') ?? undefined,
    state: search.get('state') ?? undefined,
    error: search.get('error') ?? undefined,
  });
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const { provider } = await context.params;
  const form = await request.formData();
  const value = (name: string) => {
    const entry = form.get(name);
    return typeof entry === 'string' ? entry : undefined;
  };

  if (!(await hasAttempt()) && value('relay') !== '1') {
    return relay(provider, form);
  }

  // Apple sends the name, once, on the first authorisation only, in a `user` JSON field — never in the token.
  let name: string | undefined;
  try {
    const user = JSON.parse(value('user') ?? '{}') as {
      name?: { firstName?: string; lastName?: string };
    };
    name =
      [user.name?.firstName, user.name?.lastName].filter(Boolean).join(' ').trim() || undefined;
  } catch {
    name = undefined;
  }
  return complete(request, provider, {
    code: value('code'),
    state: value('state'),
    error: value('error'),
    name,
  });
}

/** Re-posts the provider's fields from our own origin, so the `SameSite=Lax` attempt cookie is included. */
function relay(provider: string, form: FormData): NextResponse {
  const escape = (text: string) =>
    text.replace(
      /[&<>"']/g,
      (char) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char,
    );
  const fields = [...form.entries()]
    .filter(
      ([key, entry]) =>
        ['code', 'state', 'user', 'error'].includes(key) && typeof entry === 'string',
    )
    .map(
      ([key, entry]) =>
        `<input type="hidden" name="${escape(key)}" value="${escape(entry as string)}">`,
    )
    .join('');
  const action = escape(`/oauth/${encodeURIComponent(provider)}/callback`);
  const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Signing you in…</title>
<meta name="referrer" content="no-referrer"></head>
<body onload="document.forms[0].submit()"><form method="post" action="${action}">
<input type="hidden" name="relay" value="1">${fields}
<p>Signing you in…</p><noscript><button type="submit">Continue</button></noscript></form></body></html>`;
  return new NextResponse(page, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

async function complete(
  request: NextRequest,
  providerParam: string,
  received: { code?: string; state?: string; error?: string; name?: string },
): Promise<NextResponse> {
  const origin = webOrigin(request.nextUrl.origin);
  const go = (path: string) => NextResponse.redirect(new URL(path, origin), 303);
  const attempt = await takeAttempt();

  const failTo = (code: string) =>
    go(
      attempt?.intent === 'link'
        ? `/settings/security?oauth=${encodeURIComponent(code)}`
        : `/login?oauth=${encodeURIComponent(code)}`,
    );

  if (!isProvider(providerParam)) {
    return go('/login');
  }
  const provider: OAuthProviderSlug = providerParam;

  // The attempt must exist, be for this provider, and carry the same state: otherwise this is a callback we did
  // not start (login CSRF, or a stale tab), and nothing is exchanged.
  if (!attempt) {
    return failTo('OAUTH_FAILED');
  }
  if (attempt.provider !== provider || !received.state || received.state !== attempt.state) {
    return failTo('OAUTH_FAILED');
  }
  if (received.error || !received.code) {
    return failTo(
      received.error === 'access_denied' || received.error === 'user_cancelled_authorize'
        ? 'CANCELLED'
        : 'OAUTH_FAILED',
    );
  }

  const redirect = redirectUri(origin, provider);
  if (attempt.intent === 'link') {
    try {
      // A callback can survive a browser re-sign-in. Never exchange on behalf of the replacement session.
      if (
        !attempt.linkOwner ||
        !(await verifyCurrentStepUpScope(attempt.linkOwner.userId, attempt.linkOwner.binding)).ok
      )
        return failTo('OAUTH_FAILED');
      let completeJson = false;
      const linked = await api<unknown>(`/api/v1/auth/oauth/${provider}/link`, {
        method: 'POST',
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        onHeaders: (headers) => {
          completeJson =
            !headers.has('content-range') &&
            headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
        },
        body: {
          code: received.code,
          codeVerifier: attempt.verifier,
          redirectUri: redirect,
          nonce: attempt.nonce,
        },
      });
      return completeJson && confirmedLink(linked, provider)
        ? go(`/settings/security?connected=${provider}`)
        : failTo('OAUTH_FAILED');
    } catch (error) {
      return failTo(error instanceof ApiError ? error.code : 'OAUTH_FAILED');
    }
  }

  let outcome: unknown;
  let whole = false;
  try {
    outcome = await api<unknown>(`/api/v1/auth/oauth/${provider}/code`, {
      method: 'POST',
      anonymous: true,
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
      onHeaders: (headers) => {
        whole = completeLoginJson(headers);
      },
      body: {
        code: received.code,
        codeVerifier: attempt.verifier,
        redirectUri: redirect,
        nonce: attempt.nonce,
        ...(received.name ? { name: received.name.slice(0, 100) } : {}),
      },
    });
  } catch (error) {
    return failTo(error instanceof ApiError ? error.code : 'OAUTH_FAILED');
  }

  if (!whole) return failTo('OAUTH_FAILED');
  const signup = confirmedOAuthSignup(outcome);
  if (signup) {
    try {
      await savePendingSignup(
        {
          ticket: signup.ticket,
          provider,
          email: signup.email,
          ...(signup.suggestedName ? { suggestedName: signup.suggestedName } : {}),
        },
        signup.expiresAt,
      );
    } catch {
      return failTo('SESSION_NOT_PERSISTED');
    }
    await queueAnalyticsEvent('registration_started', { method: provider });
    return go('/register/oauth');
  }
  const login = confirmedLoginReceipt(outcome);
  if (!login) return failTo('OAUTH_FAILED');
  const applied = await applyLoginOutcome(outcome);
  if ('error' in applied) {
    return failTo(applied.code);
  }
  if (login.status === 'AUTHENTICATED') {
    await queueAnalyticsEvent('login_completed', { method: provider, mfaUsed: false });
  }
  return go(applied.next);
}
