import { API_URL } from './account';

export type ExpectedPostRevision = {
  id: string;
  body: string;
  locationName: string;
  feeling: string;
};

const maxBytes = 16 * 1024;
const timeoutMs = 1500;
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A false value means the exact authorized fixture was read, but its revision did not match. */
export function matchesFixtureRevision(
  value: unknown,
  expected: ExpectedPostRevision,
): boolean | null {
  if (typeof value !== 'object' || !value || !('id' in value) || value.id !== expected.id) {
    return null;
  }
  if (!('isOwn' in value) || value.isOwn !== true) return null;
  return (
    'body' in value &&
    value.body === expected.body &&
    'locationName' in value &&
    value.locationName === expected.locationName &&
    'feeling' in value &&
    value.feeling === expected.feeling &&
    'editedAt' in value &&
    typeof value.editedAt === 'string' &&
    Number.isFinite(Date.parse(value.editedAt))
  );
}

/**
 * Failure-only, so it cannot affect the Save or the test's original assertions. Never reads a
 * browser response/trace, follows redirects, resets rate limits, or uses a non-fixture API.
 */
export async function readFixtureRevision(
  token: string,
  expected: ExpectedPostRevision,
): Promise<boolean | null> {
  if (process.env.PLAYWRIGHT_BASE_URL || !uuid.test(expected.id)) return null;
  try {
    const api = new URL(API_URL);
    if (
      api.protocol !== 'http:' ||
      !loopback.has(api.hostname) ||
      api.username ||
      api.password ||
      api.pathname !== '/' ||
      api.search ||
      api.hash
    ) {
      return null;
    }

    const response = await fetch(new URL(`/api/v1/posts/${expected.id}`, api), {
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Nexora-Platform': 'web',
        'X-Nexora-App-Version': '0.1.0',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => {});
      return null;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let data = '';
    let complete = false;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
          complete = true;
          break;
        }
        bytes += chunk.value.byteLength;
        if (bytes > maxBytes) return null;
        data += decoder.decode(chunk.value, { stream: true });
      }
      return matchesFixtureRevision(JSON.parse(data + decoder.decode()) as unknown, expected);
    } finally {
      if (!complete) void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } catch {
    return null;
  }
}
