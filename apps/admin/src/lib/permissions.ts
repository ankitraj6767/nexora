import { ApiError, api } from './api';
import type { AccountDetail, ProfileView, RoleDescription } from './types';

/**
 * The permissions the signed-in staff member's standing roles confer, derived from the API's own answers.
 *
 * <h2>Why this exists, and why it is not a control</h2>
 * The console's rule is to render a control and let the server refuse it (see the shell's comment in
 * `layout.tsx`). A few controls are better hidden when they cannot work — offering "open a case" to an
 * analyst is a form that can only fail — and there is no `GET /me/permissions`. So this composes three reads
 * the console already makes elsewhere: `GET /users/me` for the caller's id, `GET /admin/users/{id}` for their
 * role grants (`admin:user:read`), and `GET /admin/permissions` for what each role confers
 * (`admin:permission:read`). The server still enforces every write; this only decides what is offered.
 *
 * Returns null when any of the three is refused or fails, so a caller can say "could not determine" rather
 * than guess either way. Note that the account read is audited by the server (`audited = true`), so call this
 * only on screens that need the answer, not from the shell.
 */
export async function callerPermissions(): Promise<Set<string> | null> {
  try {
    const me = await api<ProfileView>('/api/v1/users/me');
    if (!me.userId) {
      return null;
    }
    const [detail, matrix] = await Promise.all([
      api<AccountDetail>(`/api/v1/admin/users/${encodeURIComponent(me.userId)}`),
      api<RoleDescription[]>('/api/v1/admin/permissions'),
    ]);
    const now = Date.now();
    const held = new Set(
      detail.roles
        .filter(
          (grant) =>
            grant.active && (!grant.expiresAt || new Date(grant.expiresAt).getTime() > now),
        )
        .map((grant) => grant.role),
    );
    const permissions = new Set<string>();
    for (const role of matrix) {
      if (held.has(role.role)) {
        role.permissions.forEach((permission) => permissions.add(permission));
      }
    }
    return permissions;
  } catch (error) {
    if (error instanceof ApiError || error instanceof TypeError) {
      return null;
    }
    throw error;
  }
}
