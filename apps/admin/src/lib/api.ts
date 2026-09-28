import { redirect } from 'next/navigation';
import {
  getAccessToken,
  getRefreshToken,
  setSession,
  clearSession,
  toSessionTokens,
} from './session';
import type { FieldError, TokenResponse } from './types';
import { cookies, headers as requestHeaders } from 'next/headers';
import { DEVICE_COOKIE, edgeHeadersFrom } from './edge-core';

/** The end user's address, user agent and device id, for the API. See `edge-core.ts`. */
async function edgeHeaders(): Promise<Record<string, string>> {
  try {
    const [incoming, jar] = await Promise.all([requestHeaders(), cookies()]);
    return edgeHeadersFrom(incoming, jar.get(DEVICE_COOKIE)?.value);
  } catch {
    return {};
  }
}

/**
 * The only place this console talks to the Nexora API.
 *
 * Mirrors `apps/web/src/lib/api.ts` with three differences that matter here:
 *
 *   - `X-Nexora-Platform: admin`, so the server can tell a console request from a product one in the
 *     access log and in any future minimum-version policy;
 *   - a `justification` option, because several admin routes require the
 *     `X-Nexora-Justification` header and the interceptor refuses the request without it. Passing it
 *     through one seam means no call site hand-assembles the header name;
 *   - `ApiError` exposes `isForbidden`, because a `403` on this console usually means "your role does
 *     not hold that permission" and the UI has something useful to say about it.
 */

const API_BASE = process.env.NEXORA_API_URL ?? 'http://localhost:8080';

const CLIENT_HEADERS = {
  'X-Nexora-Platform': 'admin',
  'X-Nexora-App-Version': process.env.NEXT_PUBLIC_APP_VERSION ?? '0.1.0',
} as const;

/** The error envelope the API returns. Shape matches `ProblemMapper` on the server. */
export interface ApiErrorBody {
  error: { code: string; message: string; requestId?: string; details?: unknown };
}

/**
 * Narrows `error.details` to field errors.
 *
 * The body is untrusted JSON, so every entry is checked rather than asserted: a detail that is not a
 * `{ field, code, message }` triple is dropped instead of rendered as `undefined`.
 */
function fieldErrorsOf(details: unknown): FieldError[] {
  if (!Array.isArray(details)) {
    return [];
  }
  return details.flatMap((detail: unknown) => {
    if (typeof detail !== 'object' || detail === null) {
      return [];
    }
    const { field, code, message } = detail as Record<string, unknown>;
    return typeof field === 'string' && typeof code === 'string' && typeof message === 'string'
      ? [{ field, code, message }]
      : [];
  });
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | undefined;
  /**
   * Per-field validation failures from a `400 VALIDATION_FAILED`.
   *
   * The top-level message on a validation failure is the generic "Some of the information you entered
   * isn't valid." — the sentence that says *what* is wrong (`OUT_OF_BOUNDS`, `TOO_SOON`) is here.
   */
  readonly fieldErrors: FieldError[];

  constructor(status: number, body: ApiErrorBody | undefined, fallback: string) {
    super(body?.error?.message ?? fallback);
    this.name = 'ApiError';
    this.status = status;
    this.code = body?.error?.code ?? 'UNKNOWN';
    this.requestId = body?.error?.requestId;
    this.fieldErrors = fieldErrorsOf(body?.error?.details);
  }

  get isUnauthenticated(): boolean {
    return this.status === 401;
  }

  /**
   * True when the caller is authenticated but not permitted.
   *
   * Distinguished from `isUnauthenticated` because the remedies are different and a console should
   * say which: re-authenticate, versus ask for the role. Both render as a redirect to sign-in if
   * conflated, which sends a moderator round a loop that cannot succeed.
   */
  get isForbidden(): boolean {
    return this.status === 403;
  }

  /** True when the server wants a recent second factor before allowing this action. */
  get needsStepUp(): boolean {
    return this.code === 'STEP_UP_REQUIRED';
  }

  /**
   * True when the caller's role requires a hardware factor the session does not carry.
   *
   * The specific case that makes `TRUST_SAFETY_ADMIN`, `ADMIN` and `SUPER_ADMIN` unusable without a
   * passkey. Surfaced separately so the UI can point at passkey enrolment rather than at a generic
   * permission error, which is what the underlying `403 MFA_REQUIRED` looks like.
   */
  get needsStrongerFactor(): boolean {
    return this.status === 403 && this.code === 'MFA_REQUIRED';
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  anonymous?: boolean;
  cache?: RequestCache;
  noRetry?: boolean;
  /**
   * Sent as `X-Nexora-Justification`. Required by routes declaring
   * `@RequiresPermission(requiresJustification = true)`; the interceptor rejects anything under 20
   * characters before the handler runs.
   */
  justification?: string;
}

/**
 * Refresh, guarded against concurrency and keyed by the token being spent.
 *
 * The refresh token is single-use and rotating; replaying one revokes the whole family. A single
 * console page fans out into several server requests, all carrying the same cookie, so without this
 * they would race to spend one token and sign the moderator out for loading a page.
 */
const refreshInFlight = new Map<string, Promise<boolean>>();

async function refreshSession(): Promise<boolean> {
  const refreshToken = await getRefreshToken();
  if (!refreshToken) {
    return false;
  }

  const existing = refreshInFlight.get(refreshToken);
  if (existing) {
    return existing;
  }

  const attempt = (async (): Promise<boolean> => {
    try {
      const response = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...CLIENT_HEADERS,
          ...(await edgeHeaders()),
        },
        body: JSON.stringify({ refreshToken }),
        cache: 'no-store',
      });

      if (!response.ok) {
        await clearSession();
        return false;
      }

      // Narrowed rather than asserted. `POST /auth/refresh` returns the flat envelope while
      // `/auth/login` nests it under `tokens`; asserting with `as` is how that came to be typed
      // wrongly in the public app.
      const tokens = toSessionTokens((await response.json()) as TokenResponse);
      if (!tokens) {
        return false;
      }

      // The rotation only counts if it was persisted — during a Server Component render Next.js
      // refuses cookie writes, and reporting success there would leave the browser presenting a
      // token the server has already treated as spent.
      return await setSession(tokens);
    } catch {
      // A network failure is not a revoked session, so the cookies are left alone.
      return false;
    } finally {
      refreshInFlight.delete(refreshToken);
    }
  })();

  refreshInFlight.set(refreshToken, attempt);
  return attempt;
}

/**
 * Calls the API.
 *
 * @throws ApiError on any non-2xx response, after one refresh attempt on a 401
 */
export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    method = 'GET',
    body,
    anonymous = false,
    cache = 'no-store',
    noRetry = false,
    justification,
  } = options;

  const headers: Record<string, string> = { ...CLIENT_HEADERS, ...(await edgeHeaders()) };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (justification) {
    headers['X-Nexora-Justification'] = justification;
  }

  if (!anonymous) {
    const token = await getAccessToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    // no-store on every console read. A cached page of moderation cases served to a different
    // reviewer is both a correctness and a confidentiality problem.
    cache,
  });

  if (response.status === 401 && !anonymous && !noRetry) {
    if (await refreshSession()) {
      return api<T>(path, { ...options, noRetry: true });
    }
  }

  if (!response.ok) {
    let parsed: ApiErrorBody | undefined;
    try {
      parsed = (await response.json()) as ApiErrorBody;
    } catch {
      // A non-JSON error body means something upstream of the application failed. The status is all
      // the information available.
    }
    throw new ApiError(response.status, parsed, `Request failed with status ${response.status}`);
  }

  if (response.status === 204 || response.status === 205) {
    return undefined as T;
  }

  // Any other 2xx may also be bodiless — `202 Accepted` from forgot-password and resend-verification is —
  // and `.json()` on an empty body throws, which a caller would report as "could not reach Nexora" for a
  // request that succeeded. Read the text once and parse only what is there.
  const text = await response.text();
  if (text === '') {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

/**
 * Calls the API and returns null on a permission failure instead of throwing.
 *
 * The console renders several panels whose permissions differ — a `SUPPORT` agent can search users
 * and cannot read the audit trail — and a `403` on one panel must not take down the page. This is
 * how a screen degrades to "you do not have access to this section" per panel.
 *
 * Only swallows 403. A 500 still throws, because a broken endpoint should not render as an empty
 * permission notice.
 */
export async function apiOrForbidden<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T | null> {
  try {
    return await api<T>(path, options);
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isForbidden) {
        return null;
      }
      /*
       * A 401 means there is no session to render this page for, and the answer is the sign-in screen.
       *
       * The shell reaches the same conclusion, but a layout and its page render *concurrently* — so
       * without this the page's own call throws while the shell is still deciding, and Next logs an
       * unhandled `ApiError` and prepares a 500 for a request whose only real problem is that nobody is
       * signed in. The shell's redirect wins the response, which is what makes this the kind of defect
       * that sits in a log for months.
       *
       * `redirect` throws its own control-flow error, which is why it is called outside the branch that
       * swallows anything.
       */
      if (error.isUnauthenticated) {
        redirect('/login');
      }
    }
    throw error;
  }
}

export { API_BASE };
