import { cookies } from 'next/headers';

/**
 * The session, held in httpOnly cookies. Tokens never reach JavaScript.
 *
 * This is the whole point of the BFF pattern in `adr/0012`. The obvious alternative — keep the
 * access token in `localStorage` and attach it from the client — means any successful XSS reads
 * it directly, and a token in `localStorage` cannot be protected by anything the browser offers.
 * With httpOnly cookies an XSS can still *act* as the user while the page is open, which is bad,
 * but it cannot exfiltrate a credential that keeps working after the tab closes. That difference
 * is between an incident and a breach.
 *
 * The consequences are deliberate:
 *
 *   - every authenticated call is made from the server (a Server Component or a Server Action),
 *     never from the browser;
 *   - the browser never learns the token, so there is no client-side "am I logged in" check —
 *     the server decides, which is where the decision belonged anyway;
 *   - `sameSite: 'lax'` covers CSRF for the top-level-navigation case, and Server Actions add
 *     their own origin check on top. `strict` would break returning from an email link, which is
 *     exactly the flow a verification mail depends on.
 */

const ACCESS_COOKIE = 'nx_at';
const REFRESH_COOKIE = 'nx_rt';

/**
 * Whether to mark the session cookies `Secure`.
 *
 * Read on every call rather than captured in a module constant, and driven by a dedicated variable
 * rather than `NODE_ENV`. Both details are load-bearing:
 *
 *   `next build` replaces `process.env.NODE_ENV` with a literal at compile time. A module-level
 *   `const isProduction = process.env.NODE_ENV === 'production'` therefore compiles to `true` and
 *   stays `true` no matter what the process environment says at runtime — the built output contained
 *   `secure:!0` with no branch left in it. A conditional that a bundler has already decided is not
 *   a conditional, and a comment claiming otherwise is worse than no comment.
 *
 *   `NEXORA_COOKIE_SECURE` is an ordinary server-side variable, so it is genuinely read at runtime.
 *
 * The default is `true`. That direction is deliberate: a misconfiguration then breaks sign-in over
 * plain HTTP, which is loud, local and harmless, instead of shipping a session token that any
 * intermediary on the network can read, which is silent and severe.
 */
function cookieSecure(): boolean {
  const explicit = process.env.NEXORA_COOKIE_SECURE;
  if (explicit !== undefined) {
    return explicit !== 'false';
  }
  return process.env.NODE_ENV !== 'development';
}

function baseCookie() {
  return {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: 'lax',
    path: '/',
  } as const;
}

/**
 * How long the browser keeps the refresh cookie.
 *
 * Slightly shorter than the server's refresh-token TTL on purpose. If the cookie outlived the
 * token, a returning user would present a credential the server has already forgotten and get an
 * error; expiring the cookie first turns that into a clean redirect to sign-in.
 */
const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 24 * 25;

/**
 * The two values a session needs, both guaranteed present.
 *
 * Deliberately stricter than the generated `TokenResponse`, whose fields are all optional because
 * springdoc cannot infer nullability from a Java record. Keeping this type strict is what forces a
 * caller to prove it has a real token before a cookie is written, rather than discovering at runtime
 * that it wrote the string "undefined". Use {@link toSessionTokens} to cross that boundary.
 */
export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * Narrows an API token envelope to a usable session, or explains why it cannot.
 *
 * This is the one place the optional-to-required step happens, and it exists because the alternative
 * — trusting the shape — has already failed once. `POST /auth/login` nests its tokens under `tokens`,
 * a hand-written type said otherwise, and the resulting `undefined` was written into a cookie and
 * reported as a successful sign-in.
 *
 * @returns the narrowed tokens, or `null` when either value is missing
 */
export function toSessionTokens(
  envelope: { accessToken?: string; refreshToken?: string } | undefined,
): SessionTokens | null {
  const accessToken = envelope?.accessToken;
  const refreshToken = envelope?.refreshToken;

  if (typeof accessToken !== 'string' || accessToken === '') {
    return null;
  }
  if (typeof refreshToken !== 'string' || refreshToken === '') {
    return null;
  }

  return { accessToken, refreshToken };
}

/**
 * Writes both tokens. Called after sign-in, verification and refresh.
 *
 * @returns `true` if the cookies were persisted, `false` if this context cannot write them
 *
 * Next.js only permits cookie writes from a Server Action or a Route Handler. During a Server
 * Component render `cookies().set()` throws, and that distinction matters enormously here: the
 * caller has usually just *spent* a single-use refresh token to obtain these values. Throwing out
 * of `setSession` would leave the browser holding the old token, which the server has already
 * rotated away — the session would be dead with no way for the user to recover except clearing
 * cookies by hand.
 *
 * So the failure is reported rather than raised, and the caller decides. It is not swallowed: a
 * caller that ignores the return value still gets the old behaviour, but `refreshSession` uses it
 * to avoid claiming a refresh succeeded when the result went nowhere.
 */
export async function setSession(tokens: SessionTokens): Promise<boolean> {
  // Refuse to write an absent token rather than storing "undefined" or "".
  //
  // This guard exists because the failure it catches already happened. The login response nests its
  // tokens under `tokens`, but this app typed that response as a flat envelope, so `accessToken` was
  // `undefined`. An empty cookie was written, sign-in reported success, and the next render bounced
  // to /login. Nothing in the logs pointed at the response shape.
  //
  // A thrown error is right here and a `false` return is not: `false` means "this context cannot
  // write cookies", which is an expected condition callers handle. Being handed nothing to write is
  // a bug in the caller, and it should be impossible to paper over.
  if (typeof tokens?.accessToken !== 'string' || tokens.accessToken === '') {
    throw new Error('setSession: accessToken is missing or empty — check the response shape.');
  }
  if (typeof tokens?.refreshToken !== 'string' || tokens.refreshToken === '') {
    throw new Error('setSession: refreshToken is missing or empty — check the response shape.');
  }

  const jar = await cookies();
  const options = baseCookie();

  try {
    // No maxAge on the access cookie: it becomes a session cookie, gone when the browser closes.
    // Its real lifetime is the 15 minutes the server enforces on the token itself, and duplicating
    // that expiry here would only create a second source of truth to disagree with.
    jar.set(ACCESS_COOKIE, tokens.accessToken, options);

    jar.set(REFRESH_COOKIE, tokens.refreshToken, {
      ...options,
      maxAge: REFRESH_MAX_AGE_SECONDS,
    });
    return true;
  } catch {
    return false;
  }
}

export async function getAccessToken(): Promise<string | undefined> {
  return (await cookies()).get(ACCESS_COOKIE)?.value;
}

export async function getRefreshToken(): Promise<string | undefined> {
  return (await cookies()).get(REFRESH_COOKIE)?.value;
}

/**
 * Clears the session locally.
 *
 * Local only — it does not revoke server-side. The caller is responsible for calling
 * `POST /auth/logout` as well, and the order matters: revoke first, then clear. Clearing first
 * would discard the token needed to authenticate the revocation, leaving a live session on the
 * server that the user believes they ended.
 */
export async function clearSession(): Promise<boolean> {
  const jar = await cookies();
  try {
    jar.delete(ACCESS_COOKIE);
    jar.delete(REFRESH_COOKIE);
    return true;
  } catch {
    // Same constraint as `setSession`: not writable during a render. Reported, not raised, so a
    // failed refresh inside a page render does not turn into an unhandled error on that page.
    return false;
  }
}

/**
 * Whether a session cookie is present.
 *
 * Presence only — it does not mean the token is valid, unexpired, or attached to a live account.
 * Callers use it as a cheap pre-filter before the real check, which is an authenticated call to the
 * API. Treating this as an authorization decision would be a security bug.
 */
export async function hasSession(): Promise<boolean> {
  return Boolean(await getAccessToken());
}

export { ACCESS_COOKIE, REFRESH_COOKIE, REFRESH_MAX_AGE_SECONDS, cookieSecure };
