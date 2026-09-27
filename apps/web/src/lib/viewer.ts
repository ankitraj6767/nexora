import { cache } from 'react';
import { api, ApiError } from './api';
import { hasSession } from './session';
import type { ProfileView } from './types';

/**
 * Who is looking, resolved once per request.
 *
 * `cache()` means the layout and the page asking the same question share one `GET /users/me` — the public
 * routes need the answer twice (which shell, and which controls), and paying for it twice per render would be
 * the kind of cost nobody notices until it is everywhere.
 *
 * Three outcomes, kept distinct because the callers treat them differently:
 *   - `{ kind: 'anonymous' }`: no session cookie at all.
 *   - `{ kind: 'expired' }`: a cookie, but the API says the session is gone (401). `(app)` sends this to
 *     `/session/expired` to clear the cookies; `(public)` simply renders the public view.
 *   - `{ kind: 'signed-in', me }`.
 * Anything else — the API down, a 5xx — is thrown, so it reaches an error boundary with a retry rather than
 * being mistaken for "signed out".
 */
export type Viewer =
  | { kind: 'anonymous' }
  | { kind: 'expired' }
  | { kind: 'signed-in'; me: ProfileView };

export const getViewer = cache(async (): Promise<Viewer> => {
  if (!(await hasSession())) {
    return { kind: 'anonymous' };
  }
  try {
    return { kind: 'signed-in', me: await api<ProfileView>('/api/v1/users/me') };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return { kind: 'expired' };
    }
    throw error;
  }
});

/** True when the reader has a live session. */
export async function isSignedIn(): Promise<boolean> {
  return (await getViewer()).kind === 'signed-in';
}
