import { API_URL, clearRateLimits } from './account';

/**
 * Makes two accounts friends, over the API.
 *
 * A friendship rather than a follow, because `WHO_CAN_MESSAGE` defaults to `FRIENDS_OF_FRIENDS` and a
 * follow does not satisfy that. Uses the same client headers the app sends, because the server enforces
 * a minimum-version policy from them.
 */
export async function befriend(
  a: { handle: string; email: string; password: string },
  b: { handle: string; email: string; password: string },
): Promise<void> {
  const aToken = await tokenFor(a);
  const bToken = await tokenFor(b);
  const bId = await userIdFor(bToken);

  clearRateLimits();
  const sent = await fetch(`${API_URL}/api/v1/graph/friend-requests/${bId}`, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${aToken}`, 'X-Nexora-Platform': 'web' },
  });
  if (!sent.ok) {
    throw new Error(`Friend request failed: ${sent.status} ${await sent.text()}`);
  }

  // `requestId`, not `id`. Reading the wrong one yields an empty path segment, a 400, and a cascade of
  // failures that all look like an unrelated bug — which is exactly what happened in
  // scripts/smoke-communities.sh, per TODO.md.
  const body = (await sent.json()) as { requestId?: string; state?: string };
  if (!body.requestId) {
    throw new Error('No requestId on the friend-request response');
  }

  // `ACCEPTED` already means the other side had requested first and this call completed the friendship,
  // so there is nothing left to accept.
  if (body.state === 'ACCEPTED') {
    return;
  }

  clearRateLimits();
  const accepted = await fetch(`${API_URL}/api/v1/graph/friend-requests/${body.requestId}/accept`, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${bToken}`, 'X-Nexora-Platform': 'web' },
  });
  if (!accepted.ok) {
    throw new Error(
      `Accepting the friend request failed: ${accepted.status} ${await accepted.text()}`,
    );
  }
}

export async function tokenFor(account: { email: string; password: string }): Promise<string> {
  clearRateLimits();
  const response = await fetch(`${API_URL}/api/v1/auth/login`, {
    method: 'POST',
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      'X-Nexora-Platform': 'web',
      'X-Nexora-App-Version': '0.1.0',
    },
    body: JSON.stringify({ identifier: account.email, password: account.password }),
  });
  if (!response.ok) {
    throw new Error(`Login failed for ${account.email}: ${response.status}`);
  }
  // Nested under `tokens`, not flat. This is the exact shape that was once typed wrongly and wrote an
  // empty cookie while reporting a successful sign-in.
  const body = (await response.json()) as { tokens?: { accessToken?: string } };
  const token = body.tokens?.accessToken;
  if (!token) {
    throw new Error(`No access token in the login response for ${account.email}`);
  }
  return token;
}

export async function userIdFor(token: string): Promise<string> {
  const response = await fetch(`${API_URL}/api/v1/users/me`, {
    redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, 'X-Nexora-Platform': 'web' },
  });
  if (!response.ok) {
    throw new Error(`Could not read own profile: ${response.status}`);
  }
  const body = (await response.json()) as { userId?: string };
  if (!body.userId) {
    throw new Error('No userId on the profile response');
  }
  return body.userId;
}
