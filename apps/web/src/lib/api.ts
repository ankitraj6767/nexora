import { getAccessToken, getRefreshToken, setSession, clearSession } from './session';
import { readRefreshOutcome } from './refresh-outcome';
import { cookies, headers as requestHeaders } from 'next/headers';
import { DEVICE_COOKIE, edgeHeadersFrom } from './edge-core';

/**
 * The end user's address, user agent and device id, for the API. See `edge-core.ts`.
 *
 * Outside a request scope (a build-time render) there is no user to describe, and `headers()` throws;
 * the call then goes out without them, which is what it would have done before this existed.
 */
async function edgeHeaders(): Promise<Record<string, string>> {
  try {
    const [incoming, jar] = await Promise.all([requestHeaders(), cookies()]);
    return edgeHeadersFrom(incoming, jar.get(DEVICE_COOKIE)?.value);
  } catch {
    return {};
  }
}

/**
 * The only place this app talks to the Nexora API.
 *
 * Centralised for two reasons that matter more than tidiness:
 *
 *   The access token is read from an httpOnly cookie, which only server code can do. Funnelling
 *   every call through here makes it impossible to accidentally write a client-side fetch that
 *   silently drops authentication and then "works" because the endpoint has an anonymous variant.
 *
 *   Refresh-on-401 has to happen in exactly one place. Scattered refresh logic means N concurrent
 *   requests each try to rotate the same single-use refresh token, and the server revokes the
 *   whole family for replay — logging the user out for the crime of loading two panels at once.
 */

const API_BASE = process.env.NEXORA_API_URL ?? 'http://localhost:8080';

/** Sent on every request so the server can enforce minimum-version policy (brief §64). */
const CLIENT_HEADERS = {
  'X-Nexora-Platform': 'web',
  'X-Nexora-App-Version': process.env.NEXT_PUBLIC_APP_VERSION ?? '0.1.0',
} as const;

/** The error envelope the API returns. Shape matches `ProblemMapper` on the server. */
export interface ApiErrorBody {
  error: { code: string; message: string; requestId?: string; details?: unknown };
}

/**
 * A failed call, carrying the server's own code and message.
 *
 * `message` is shown to users directly. That is safe because the server writes those strings for
 * exactly that purpose — see `ErrorCode` — and it is better than a client-side lookup table that
 * drifts out of step with the codes the server actually sends.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | undefined;

  constructor(status: number, body: ApiErrorBody | undefined, fallback: string) {
    super(body?.error?.message ?? fallback);
    this.name = 'ApiError';
    this.status = status;
    this.code = body?.error?.code ?? 'UNKNOWN';
    this.requestId = body?.error?.requestId;
    this.details = body?.error?.details;
  }

  /** Per-field problems on a `VALIDATION_FAILED`, as `{ field, code, message }`. */
  readonly details: unknown;

  /** The server's message for one field, when it sent one. More useful than the generic envelope text. */
  fieldMessage(field: string): string | undefined {
    if (!Array.isArray(this.details)) {
      return undefined;
    }
    const match = (this.details as { field?: string; message?: string }[]).find(
      (detail) => detail?.field === field,
    );
    return match?.message;
  }

  /** The server's machine code for one field (`BLANK`, `TOO_LONG`, …), for a client-side localised message. */
  fieldCode(field: string): string | undefined {
    if (!Array.isArray(this.details)) {
      return undefined;
    }
    const match = (this.details as { field?: string; code?: string }[]).find(
      (detail) => detail?.field === field,
    );
    return match?.code;
  }

  /** True when the caller should send the user to sign in rather than show an error. */
  get isUnauthenticated(): boolean {
    return this.status === 401;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Skips the Authorization header. For register, login and verify. */
  anonymous?: boolean;
  /**
   * Next's cache behaviour. Defaults to `no-store`, which is correct for every personalised
   * surface — a cached feed served to the wrong viewer is a privacy incident, not a stale page.
   */
  cache?: RequestCache;
  /** Cancels an optional read, including the response body. */
  signal?: AbortSignal;
  /** Suppresses refresh and retry on 401. Also set internally to stop recursion. */
  noRetry?: boolean;
  /** The documented success status when success itself is a mutation receipt. */
  expectedStatus?: number;
  /** Bound one opt-in JSON response before parsing it. Prior callers do not opt in. */
  boundedJsonBytes?: number;
  /** Do not follow a redirect when the exact mutation endpoint must provide its receipt. */
  rejectRedirect?: boolean;
  /**
   * Receives the headers of a successful response — for lists whose body must stay a bare array and whose
   * next-page cursor therefore travels in `X-Next-Cursor` (the comment thread).
   */
  onHeaders?: (headers: Headers) => void;
}

/**
 * Refresh, guarded against concurrency.
 *
 * The refresh token is single-use and rotating: replaying one revokes the entire family. Two
 * requests refreshing at once would do precisely that, so the in-flight promise is shared and
 * every waiter gets the same outcome.
 *
 * Keyed by the token being spent, not held in one global slot. A single slot is shared by every
 * concurrent request on the server, so one user's in-flight refresh would be handed to a different
 * user's request — which then resolves as a success and retries with its own, still-invalid token.
 * Keying by token means only the requests actually presenting that token wait for its rotation.
 *
 * Most refreshes now happen in `middleware.ts`, which runs before the render and can persist the
 * result. This path remains for Server Actions, where a 401 can occur after middleware has already
 * passed the request through.
 */
type SessionRefreshResult = 'refreshed' | 'revoked' | 'unavailable' | 'missing';
const refreshInFlight = new Map<string, Promise<SessionRefreshResult>>();

/**
 * 401s that are about what the user typed, not about the session: a wrong or expired one-time code, a wrong
 * password. Refreshing and retrying those would resubmit the same wrong code — spending a second of the
 * challenge's five attempts on a guess the user never made — and rotate the session for nothing.
 */
const CREDENTIAL_REJECTIONS = new Set(['OTP_INVALID', 'OTP_EXPIRED', 'INVALID_CREDENTIALS']);

async function isCredentialRejection(response: Response): Promise<boolean> {
  try {
    const parsed = (await response.clone().json()) as ApiErrorBody;
    return CREDENTIAL_REJECTIONS.has(parsed?.error?.code ?? '');
  } catch {
    return false;
  }
}

async function refreshSession(): Promise<SessionRefreshResult> {
  const refreshToken = await getRefreshToken();
  if (!refreshToken) {
    return 'missing';
  }

  const existing = refreshInFlight.get(refreshToken);
  if (existing) {
    return existing;
  }

  const attempt = (async (): Promise<SessionRefreshResult> => {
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
        redirect: 'error',
      });
      const outcome = await readRefreshOutcome(response);

      if (outcome.kind === 'revoked') {
        // The server has explicitly refused the refresh credential.
        await clearSession();
        return 'revoked';
      }
      if (outcome.kind === 'unavailable') return 'unavailable';

      // A rotation only counts if cookies were persisted. Do not retry the original protected
      // call on a server-component render that could not store the replacement credential.
      return (await setSession(outcome.tokens)) ? 'refreshed' : 'unavailable';
    } catch {
      // A transport failure is not evidence the session was revoked.
      return 'unavailable';
    } finally {
      refreshInFlight.delete(refreshToken);
    }
  })();

  refreshInFlight.set(refreshToken, attempt);
  return attempt;
}

/** Reads only bounded successful JSON for callers explicitly requesting it. */
async function readBoundedJson<T>(response: Response, maxBytes: number): Promise<T> {
  const media = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  const length = response.headers.get('content-length');
  if (
    media !== 'application/json' ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) ||
    !response.body
  ) {
    throw new Error('Unusable bounded response');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let json = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) throw new Error('Unusable bounded response');
      json += decoder.decode(chunk.value, { stream: true });
    }
    const encoding = response.headers.get('content-encoding')?.trim().toLowerCase();
    if (length !== null && (!encoding || encoding === 'identity') && bytes !== Number(length)) {
      throw new Error('Unusable bounded response');
    }
    return JSON.parse(json + decoder.decode()) as T;
  } finally {
    reader.releaseLock();
  }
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
    signal,
  } = options;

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
    ...(signal ? { signal } : {}),
    ...(options.rejectRedirect ? { redirect: 'error' as const } : {}),
    cache,
  });

  if (
    response.status === 401 &&
    !anonymous &&
    !noRetry &&
    !(await isCredentialRejection(response))
  ) {
    // The access token is short-lived, so a 401 mid-session is expected rather than exceptional.
    const refreshed = await refreshSession();
    if (refreshed === 'refreshed') {
      return api<T>(path, { ...options, noRetry: true });
    }
    if (refreshed === 'unavailable') {
      // getViewer interprets 401 as a dead session and routes through cookie-clearing sign-out.
      // Preserve the retryable failure instead of reporting the original (expired access) 401.
      throw new ApiError(
        503,
        {
          error: {
            code: 'DEPENDENCY_UNAVAILABLE',
            message: 'Could not refresh your session. Try again.',
          },
        },
        'Could not refresh your session. Try again.',
      );
    }
  }

  if (!response.ok) {
    if (options.boundedJsonBytes !== undefined) {
      void response.body?.cancel().catch(() => {});
      throw new ApiError(response.status, undefined, 'Response could not be confirmed');
    }
    let parsed: ApiErrorBody | undefined;
    try {
      parsed = (await response.json()) as ApiErrorBody;
    } catch {
      // A non-JSON error body means something upstream of the application failed — a proxy, a
      // gateway. There is nothing to parse and the status is all the information available.
    }
    throw new ApiError(response.status, parsed, `Request failed with status ${response.status}`);
  }

  if (options.expectedStatus !== undefined && response.status !== options.expectedStatus) {
    // Next may tee the response body. Cancellation can wait for the other branch, so do not
    // wait for it before returning an unconfirmed outcome. Never decode the rejected body.
    void response.body?.cancel().catch(() => {});
    throw new ApiError(response.status, undefined, 'Request outcome could not be confirmed');
  }

  if (options.boundedJsonBytes !== undefined) {
    try {
      options.onHeaders?.(response.headers);
      return await readBoundedJson<T>(response, options.boundedJsonBytes);
    } catch {
      void response.body?.cancel().catch(() => {});
      throw new ApiError(response.status, undefined, 'Response could not be confirmed');
    }
  }

  options.onHeaders?.(response.headers);

  // 204 and 205 carry no body; calling .json() on them throws.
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
