import type { Metadata } from 'next';
import Link from 'next/link';
import { apiOrForbidden } from '@/lib/api';
import { accountStatePill, humanise, timestamp } from '@/lib/format';
import type { RoleDescription, StaffMember } from '@/lib/types';
import { Panel, NoAccess, Empty } from '../Panel';

export const metadata: Metadata = { title: 'Staff & roles' };

/**
 * The staff roster and the role → permission table.
 *
 * <h2>This is the access review</h2>
 * It shows lapsed grants next to live ones, and it marks a grant with no expiry. Those are the two things
 * a periodic review is looking for: access that outlived its reason, and access that was never given an
 * end date. A roster that showed only live, current grants would hide both.
 *
 * <h2>Granting lives on the account, not here</h2>
 * A grant is about one person, and the account screen is where the reviewer can see that person's
 * state, sessions and existing grants before adding another — so the grant and revoke controls are there.
 * `admin:role:grant` is held only by `ADMIN`, which requires a passkey, so for every role that can reach
 * the console with an authenticator code today those controls return the server's refusal; that refusal
 * is the honest answer, and it names the permission.
 */
export default async function StaffPage() {
  const [roster, matrix] = await Promise.all([
    apiOrForbidden<StaffMember[]>('/api/v1/admin/staff'),
    apiOrForbidden<RoleDescription[]>('/api/v1/admin/permissions'),
  ]);

  return (
    <>
      <h1 className="mb-16 text-xl">Staff &amp; roles</h1>

      <Panel
        title="Roster"
        description="Every account holding a role other than USER. Lapsed grants are shown."
      >
        {roster === null ? (
          <NoAccess permission="admin:staff:read" />
        ) : roster.length === 0 ? (
          <Empty hint="A staff role has to be granted before anybody appears here.">
            No staff accounts.
          </Empty>
        ) : (
          <table className="nx-table">
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col">State</th>
                <th scope="col">Roles</th>
              </tr>
            </thead>
            <tbody>
              {roster.map((member) => (
                <tr key={member.userId}>
                  <td>
                    <Link
                      href={`/users/${member.userId}`}
                      className="nx-focusable rounded-sm font-medium text-accent-text underline"
                    >
                      @{member.handle}
                    </Link>
                    <span className="block text-xs text-text-muted">{member.displayName}</span>
                  </td>
                  <td>
                    <span className={accountStatePill(member.state)}>{humanise(member.state)}</span>
                  </td>
                  <td>
                    <ul className="space-y-4">
                      {member.grants.map((grant) => (
                        <li key={grant.grantId} className="flex flex-wrap items-center gap-8">
                          <span className="font-medium">{grant.role}</span>
                          {grant.active ? null : <span className="nx-pill-neutral">lapsed</span>}
                          {/*
                            A permanent grant is flagged as a warning, not neutral. It is exactly what
                            this screen exists to surface: access with no end date survives somebody
                            changing team.
                          */}
                          {grant.active && !grant.expiresAt ? (
                            <span className="nx-pill-warning">no expiry</span>
                          ) : null}
                          {grant.expiresAt ? (
                            <span className="text-xs text-text-muted">
                              until {timestamp(grant.expiresAt)}
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="Granting and revoking" description="On each account's page.">
        <Empty hint="Open an account from the roster or from Accounts. The server enforces the grant ceiling, the self-grant refusal and a 365-day cap; granting needs admin:role:grant (ADMIN, which requires a passkey) and revoking admin:role:revoke.">
          Roles are granted and revoked from the account they belong to.
        </Empty>
      </Panel>

      <Panel
        title="What each role confers"
        description="The compiled table. Changing it is a code change, not a setting."
      >
        {matrix === null ? (
          <NoAccess permission="admin:permission:read" />
        ) : (
          <div className="divide-y divide-border">
            {matrix.map((role) => (
              <details key={role.role} className="px-16 py-12">
                <summary className="nx-focusable cursor-pointer rounded-sm">
                  <span className="font-medium text-text">{role.role}</span>
                  <span className="ml-8 text-xs text-text-muted">
                    rank {role.rank} · {role.kind.toLowerCase()} · {role.permissions.length}{' '}
                    permission(s)
                  </span>
                  {role.requiresWebauthn ? (
                    <span className="nx-pill-warning ml-8">needs a passkey</span>
                  ) : role.requiresMfa ? (
                    <span className="nx-pill-neutral ml-8">needs a second factor</span>
                  ) : null}
                  {role.grantable ? null : (
                    <span className="nx-pill-neutral ml-8">not grantable</span>
                  )}
                </summary>
                {role.permissions.length === 0 ? (
                  <p className="mt-8 text-sm text-text-muted">
                    No permissions. A service account starts empty and is granted an explicit
                    allowlist, so the role alone confers nothing.
                  </p>
                ) : (
                  <ul className="mt-8 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {role.permissions.map((permission) => (
                      <li key={permission}>
                        <code className="text-xs text-text-muted">{permission}</code>
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            ))}
          </div>
        )}
      </Panel>
    </>
  );
}
