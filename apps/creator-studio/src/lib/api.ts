import { redirect } from 'next/navigation';
import {
  getAccessToken,
  getRefreshToken,
  setSession,
  clearSession,
  toSessionTokens,
} from './session';
import type { TokenResponse } from './types';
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
 * The only place Creator Studio talks to the Nexora API.
 *
 * Mirrors `apps/web/src/lib/api.ts` and `apps/admin/src/lib/api.ts`. The one difference that matters
 * is the platform header — `X-Nexora-Platform: creator` — so the server can tell a studio request from
 * a product or console one in the access log and in any future minimum-version policy. `ApiError`
 * exposes `isForbidden` because a `403` here usually means the account does not hold the creator or
 * business role a surface needs, and the UI has something useful to say about that rather than looping
 * through sign-in.
 */

const API_BASE = process.env.NEXORA_API_URL ?? 'http://localhost:8080';

const CLIENT_HEADERS = {
  'X-Nexora-Platform': 'creator',
  'X-Nexora-App-Version': process.env.NEXT_PUBLIC_APP_VERSION ?? '0.1.0',
} as const;

/** The error envelope the API returns. Shape matches `ProblemMapper` on the server. */
export interface ApiErrorBody {
  error: { code: string; message: string; requestId?: string; details?: unknown };
}

/** `NexoraException.FieldError` — one entry of `error.details` on a `400 VALIDATION_FAILED`. */
export interface FieldError {
  field: string;
  code: string;
  message: string;
}

/** Narrows untrusted `error.details` to field errors, dropping anything that is not one. */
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
   * Per-field failures on a `400 VALIDATION_FAILED`. The top-level message there is generic ("isn't
   * valid"); the sentence that says what to fix — "Schedule at least 5 minutes ahead" — is here.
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

  /** The message a person should read: the field sentences when there are any, else the top line. */
  get readable(): string {
    return this.fieldErrors.length > 0
      ? this.fieldErrors.map((detail) => detail.message).join(' ')
      : this.message;
  }

  /** True when the caller should be sent to sign in rather than shown an error. */
  get isUnauthenticated(): boolean {
    return this.status === 401;
  }

  /**
   * True when the caller is authenticated but not permitted.
   *
   * Distinguished from `isUnauthenticated` because the remedies differ: re-authenticate versus ask
   * for the role. A studio surface that needs `CREATOR` or `BUSINESS` renders an explanation from
   * this rather than bouncing a signed-in user round a loop that cannot succeed.
   */
  get isForbidden(): boolean {
    return this.status === 403;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Skips the Authorization header. For login, refresh and verify. */
  anonymous?: boolean;
  cache?: RequestCache;
  /** Suppresses the refresh-and-retry on 401. Set internally to stop recursion. */
  noRetry?: boolean;
  /** An exact mutation receipt, which must come from the requested endpoint without redirects. */
  expectedStatus?: number;
  /**
   * Receives the headers of a successful response. For the few lists whose body must stay a bare array and whose
   * next-page cursor therefore travels in `X-Next-Cursor` (a post's comment thread).
   */
  onHeaders?: (headers: Headers) => void;
}

/**
 * Refresh, guarded against concurrency and keyed by the token being spent.
 *
 * The refresh token is single-use and rotating; replaying one revokes the whole family. A single
 * studio page fans out into several server requests, all carrying the same cookie, so without this
 * they would race to spend one token and sign the creator out for loading a page.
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

      const tokens = toSessionTokens((await response.json()) as TokenResponse);
      if (!tokens) {
        return false;
      }

      // The rotation only counts if it was persisted — during a Server Component render Next.js
      // refuses cookie writes, and reporting success there would leave the browser presenting a token
      // the server has already treated as spent.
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
  const { method = 'GET', body, anonymous = false, cache = 'no-store', noRetry = false } = options;

  const headers: Record<string, string> = { ...CLIENT_HEADERS, ...(await edgeHeaders()) };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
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
    ...(options.expectedStatus !== undefined ? { redirect: 'error' as const } : {}),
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

  if (options.expectedStatus !== undefined && response.status !== options.expectedStatus) {
    void response.body?.cancel().catch(() => {});
    throw new ApiError(response.status, undefined, 'Request outcome could not be confirmed');
  }

  options.onHeaders?.(response.headers);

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
 * The studio renders several panels whose access differs — a page's insights need a page admin role,
 * the content library needs only a session — and a `403` on one panel must not take down the page.
 * This is how a screen degrades to "you do not have access to this section" per panel.
 *
 * Only swallows 403. A 500 still throws, and a 401 redirects to sign-in, because a broken endpoint
 * should not render as an empty permission notice and a missing session is not a permission problem.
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
      if (error.isUnauthenticated) {
        redirect('/login');
      }
    }
    throw error;
  }
}

export { API_BASE };
