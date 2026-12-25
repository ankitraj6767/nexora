import type { OAuthProviderSlug } from './oauth';

type Receipt = { authorizationUrl: string; nonce: string; expiresAt: string };
const official: Record<OAuthProviderSlug, string> = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  apple: 'https://appleid.apple.com/auth/authorize',
};

function isLoopback(hostname: string) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

/** Confirm the receipt matches the locally generated ceremony, not just an arbitrary destination. */
export function readLinkAuthorization(
  value: unknown,
  provider: OAuthProviderSlug,
  redirect: string,
  state: string,
  challenge: string,
  requestStart: number,
  now: number,
): Receipt | null {
  if (!value || typeof value !== 'object') return null;
  const { authorizationUrl, nonce, expiresAt } = value as Record<string, unknown>;
  if (
    typeof authorizationUrl !== 'string' ||
    authorizationUrl.length > 8192 ||
    typeof nonce !== 'string' ||
    nonce.length !== 43 ||
    !/^[A-Za-z0-9_-]+$/.test(nonce) ||
    typeof expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    Date.parse(expiresAt) <= now ||
    Date.parse(expiresAt) > requestStart + 10 * 60_000 + 30_000
  )
    return null;
  try {
    const url = new URL(authorizationUrl);
    const localCallback = new URL(redirect);
    const endpoint = url.origin + url.pathname;
    const mock =
      localCallback.protocol === 'http:' &&
      isLoopback(localCallback.hostname) &&
      url.protocol === 'http:' &&
      isLoopback(url.hostname) &&
      url.pathname === '/' + provider + '/authorize';
    if ((endpoint !== official[provider] && !mock) || url.username || url.password || url.hash)
      return null;
    const expected: Record<string, string> = {
      redirect_uri: redirect,
      state,
      nonce,
      response_type: 'code',
      ...(provider === 'google'
        ? {
            scope: 'openid email profile',
            code_challenge: challenge,
            code_challenge_method: 'S256',
            prompt: 'select_account',
          }
        : { scope: 'name email', response_mode: 'form_post' }),
    };
    const params = url.searchParams;
    const clientId = params.get('client_id');
    if (
      !clientId ||
      clientId.length > 256 ||
      params.getAll('client_id').length !== 1 ||
      [...params].length !== Object.keys(expected).length + 1 ||
      Object.entries(expected).some(
        ([key, val]) => params.getAll(key).length !== 1 || params.get(key) !== val,
      )
    )
      return null;
    return { authorizationUrl, nonce, expiresAt };
  } catch {
    return null;
  }
}

/** The server may return an already-connected identity idempotently; its own linkedAt is authoritative. */
export function confirmedLink(value: unknown, provider: OAuthProviderSlug): boolean {
  if (!value || typeof value !== 'object') return false;
  const result = value as Record<string, unknown>;
  return (
    result.provider === provider.toUpperCase() &&
    typeof result.linkedAt === 'string' &&
    Number.isFinite(Date.parse(result.linkedAt)) &&
    (result.email === undefined || result.email === null || typeof result.email === 'string')
  );
}
