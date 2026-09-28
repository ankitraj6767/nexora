import type { Metadata } from 'next';
import Link from 'next/link';
import { api, apiOrForbidden } from '@/lib/api';
import { accountStatePill, humanise, shortId, timestamp } from '@/lib/format';
import { INVITATION_TTL_DAYS } from '@/lib/limits';
import { param, queryOf, read, type Read } from '@/lib/read';
import type {
  ProfileView,
  RoleDescription,
  RoleGrant,
  StaffInvitation,
  StaffInvitationStatus,
  StaffMember,
} from '@/lib/types';
import { Panel, NoAccess, Empty, ReadFailure } from '../Panel';
import { InviteForm } from './InviteForm';
import { RevokeInvitation } from './RevokeInvitation';
import { StaffAccessControls } from './StaffAccessControls';
import { activeStaffRoles, invitationStanding } from './standing';

export const metadata: Metadata = { title: 'Staff & roles' };

/** The list filter. `EXPIRED` is derived by the server from `PENDING`, so it is read as `PENDING`. */
const FILTERS: readonly StaffInvitationStatus[] = ['PENDING', 'EXPIRED', 'ACCEPTED', 'REVOKED'];

function invitationPill(status: StaffInvitationStatus): string {
  switch (status) {
    case 'PENDING':
      return 'nx-pill-warning';
    case 'ACCEPTED':
      return 'nx-pill-success';
    default:
      return 'nx-pill-neutral';
  }
}

/**
 * The staff roster, invitations, and the role → permission table.
 *
 * <h2>This is the access review</h2>
 * It shows lapsed grants next to live ones, and it marks a grant with no expiry. Those are the two things
 * a periodic review is looking for: access that outlived its reason, and access that was never given an
 * end date. A roster that showed only live, current grants would hide both.
 *
 * <h2>Creating a staff account is an invitation</h2>
 * Nobody sets a credential for somebody else. The invite form mails an enrolment link; the role exists only
 * once the invitee accepts on their own account with a verified matching email and the factor the role
 * needs (`/staff/accept`). The list shows masked addresses only — the server keeps nothing more readable,
 * and the token is never returned by anything. Inviting and revoking need `admin:staff:create` (ADMIN); the
 * form is offered only to a caller whose roles confer it, with the roles the server would accept from them.
 *
 * <h2>Disabling is per account, on the roster</h2>
 * `admin:staff:disable` removes every staff grant and ends every session; re-enabling restores what it
 * removed where a fresh grant would be allowed. Both are step-up protected, and the result says exactly
 * what happened, role by role.
 *
 * <h2>Granting lives on the account, not here</h2>
 * A grant is about one person, and the account screen is where the reviewer can see that person's
 * state, sessions and existing grants before adding another.
 */
export default async function StaffPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  // Only the known statuses: anything else would be a `400` from the server for a mistyped URL.
  const requested = param(raw.status)?.toUpperCase();
  const filter = FILTERS.find((value) => value === requested);
  const serverStatus = filter === 'EXPIRED' ? 'PENDING' : filter;

  const [roster, matrix, me, invitations] = await Promise.all([
    apiOrForbidden<StaffMember[]>('/api/v1/admin/staff'),
    apiOrForbidden<RoleDescription[]>('/api/v1/admin/permissions'),
    api<ProfileView>('/api/v1/users/me'),
    read<StaffInvitation[]>(`/api/v1/admin/staff/invitations${queryOf({ status: serverStatus })}`),
  ]);
  const ownGrants: Read<RoleGrant[]> = me.userId
    ? await read<RoleGrant[]>(`/api/v1/admin/users/${encodeURIComponent(me.userId)}/roles`)
    : { status: 'error', message: 'Your account id could not be read.' };

  // PENDING and EXPIRED are one server filter; the derived status separates them.
  const shown =
    invitations.status === 'ok' && (filter === 'PENDING' || filter === 'EXPIRED')
      ? invitations.data.filter((invitation) => invitation.status === filter)
      : invitations.status === 'ok'
        ? invitations.data
        : [];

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
          <Empty hint="A staff role has to be granted, or an invitation accepted, before anybody appears here.">
            No staff accounts.
          </Empty>
        ) : (
          <table className="nx-table">
            <thead>
              <tr>
                <th scope="col">Account</th>
                <th scope="col">State</th>
                <th scope="col">Roles</th>
                <th scope="col">Staff access</th>
              </tr>
            </thead>
            <tbody>
              {roster.map((member) => {
                const staffRoles = activeStaffRoles(member.grants);
                return (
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
                      <span className={accountStatePill(member.state)}>
                        {humanise(member.state)}
                      </span>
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
                    <td className="min-w-[16rem]">
                      <details>
                        <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
                          {staffRoles.length > 0 ? 'Disable…' : 'Re-enable…'}
                        </summary>
                        <div className="mt-8">
                          <StaffAccessControls
                            userId={member.userId}
                            handle={member.handle}
                            activeStaffRoles={staffRoles}
                            self={member.userId === me.userId}
                          />
                        </div>
                      </details>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel
        title="Invite a staff member"
        description={`Mails an enrolment link that works for ${INVITATION_TTL_DAYS} days. Nothing is granted until the invitee accepts.`}
      >
        <InvitePanel matrix={matrix} ownGrants={ownGrants} />
      </Panel>

      <Panel
        title="Invitations"
        description="Newest first, up to 100. Masked addresses only; the link itself is never shown to anybody."
        action={
          <form method="GET" className="flex flex-wrap items-end gap-8">
            <div>
              <label htmlFor="invitation-status" className="nx-label">
                Status
              </label>
              <select
                id="invitation-status"
                name="status"
                className="nx-input"
                defaultValue={filter ?? ''}
              >
                <option value="">All</option>
                {FILTERS.map((value) => (
                  <option key={value} value={value}>
                    {humanise(value)}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="nx-btn-secondary">
              Filter
            </button>
          </form>
        }
      >
        {invitations.status !== 'ok' ? (
          <ReadFailure result={invitations} permission="admin:staff:read" />
        ) : shown.length === 0 ? (
          <Empty hint="Invitations are sent from the form above.">
            {filter ? `No ${filter.toLowerCase()} invitations.` : 'No invitations.'}
          </Empty>
        ) : (
          <ul className="divide-y divide-border">
            {shown.map((invitation) => (
              <InvitationRow key={invitation.id} invitation={invitation} meId={me.userId} />
            ))}
          </ul>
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

/**
 * The invite form, or the reason it is not offered.
 *
 * Offered only when the caller's own grants confer `admin:staff:create` and at least one staff role sits
 * below theirs. Both facts come from the API (`/admin/permissions` and `/admin/users/{me}/roles`); when
 * either read is refused, the panel names the permission rather than offering a form that can only fail.
 */
function InvitePanel({
  matrix,
  ownGrants,
}: {
  matrix: RoleDescription[] | null;
  ownGrants: Read<RoleGrant[]>;
}) {
  if (matrix === null) {
    return <NoAccess permission="admin:permission:read" />;
  }
  if (ownGrants.status !== 'ok') {
    return <ReadFailure result={ownGrants} permission="admin:staff:read" />;
  }
  const { canInvite, invitable } = invitationStanding(matrix, ownGrants.data);
  if (!canInvite) {
    return <NoAccess permission="admin:staff:create" />;
  }
  if (invitable.length === 0) {
    return (
      <Empty hint="An invitation can only carry a staff role below your own, and never super admin.">
        There is no staff role you can invite to.
      </Empty>
    );
  }
  return <InviteForm invitable={invitable} />;
}

function InvitationRow({
  invitation,
  meId,
}: {
  invitation: StaffInvitation;
  meId: string | undefined;
}) {
  return (
    <li className="space-y-8 px-16 py-12 text-sm">
      <div className="flex flex-wrap items-center gap-8">
        <span className="font-medium text-text">{invitation.emailHint}</span>
        <span className="text-text-muted">as {humanise(invitation.role)}</span>
        <span className={invitationPill(invitation.status)}>{invitation.status}</span>
        <span className="text-text-muted">
          by{' '}
          <span title={invitation.invitedBy}>
            {invitation.invitedBy === meId ? 'you' : shortId(invitation.invitedBy)}
          </span>
        </span>
        <time className="ml-auto text-xs text-text-subtle" dateTime={invitation.createdAt}>
          {timestamp(invitation.createdAt)}
        </time>
      </div>
      <p className="whitespace-pre-wrap text-text">{invitation.justification}</p>
      <dl className="flex flex-wrap gap-16 text-xs text-text-muted">
        <div>
          <dt className="inline">
            Link {invitation.status === 'EXPIRED' ? 'expired' : 'expires'}:{' '}
          </dt>
          <dd className="inline">{timestamp(invitation.expiresAt)}</dd>
        </div>
        <div>
          <dt className="inline">Role would expire: </dt>
          <dd className="inline">
            {invitation.grantExpiresAt ? timestamp(invitation.grantExpiresAt) : 'never'}
          </dd>
        </div>
        {invitation.acceptedAt ? (
          <div>
            <dt className="inline">Accepted: </dt>
            <dd className="inline">
              {timestamp(invitation.acceptedAt)}
              {invitation.acceptedUserId ? (
                <>
                  {' by '}
                  <Link
                    href={`/users/${encodeURIComponent(invitation.acceptedUserId)}`}
                    className="nx-focusable rounded-sm text-accent-text underline"
                    title={invitation.acceptedUserId}
                  >
                    {shortId(invitation.acceptedUserId)}
                  </Link>
                </>
              ) : null}
            </dd>
          </div>
        ) : null}
        {invitation.approvalId ? (
          <div>
            <dt className="inline">Waiting on approval: </dt>
            <dd className="inline">
              <Link
                href={`/approvals?status=ALL${
                  invitation.acceptedUserId
                    ? `&targetUserId=${encodeURIComponent(invitation.acceptedUserId)}`
                    : ''
                }`}
                className="nx-focusable rounded-sm text-accent-text underline"
                title={invitation.approvalId}
              >
                {shortId(invitation.approvalId)}
              </Link>
            </dd>
          </div>
        ) : null}
        {invitation.revokedAt ? (
          <div>
            <dt className="inline">Revoked: </dt>
            <dd className="inline">{timestamp(invitation.revokedAt)}</dd>
          </div>
        ) : null}
      </dl>
      {invitation.status === 'PENDING' ? (
        <details>
          <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
            Revoke…
          </summary>
          <div className="mt-8 rounded-md border border-border p-12">
            <RevokeInvitation invitation={invitation} />
          </div>
        </details>
      ) : null}
    </li>
  );
}
