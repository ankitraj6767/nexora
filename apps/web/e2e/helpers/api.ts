import { API_URL, clearRateLimits } from './account';

/**
 * A direct API call as a given account, for setting up the state a test is *about* without driving
 * unrelated UI to get there (the same reasoning as `createVerifiedAccount`).
 *
 * Throws with the server's body on a non-2xx, so a failed setup reads as a setup failure rather than as a
 * confusing assertion further down.
 */
export async function apiAs<T>(
  token: string | null,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  clearRateLimits();
  const response = await fetch(`${API_URL}${path}`, {
    method,
    redirect: 'error',
    headers: {
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    throw new Error(`${method} ${path} failed: ${response.status} ${await response.text()}`);
  }
  const text = await response.text();
  return (text === '' ? undefined : JSON.parse(text)) as T;
}

/** Polls `probe` until it returns something truthy, for state that lands asynchronously (indexing, fan-out). */
export async function eventually<T>(
  probe: () => Promise<T | null | undefined | false>,
  { timeoutMs = 20_000, intervalMs = 500 } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe().catch(() => null);
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error('The expected state did not arrive in time');
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
