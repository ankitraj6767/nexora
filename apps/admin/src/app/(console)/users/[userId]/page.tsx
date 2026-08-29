import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { api, apiOrForbidden, ApiError } from '@/lib/api';
import { accountStatePill, humanise, shortId, timestamp } from '@/lib/format';
import type { AccountDetail, AuditEntry } from '@/lib/types';
import { Panel, NoAccess, Empty, ErrorState } from '../../Panel';
import { AccountStateForm } from './AccountStateForm';

export const metadata: Metadata = { title: 'Account' };

/**
 * One account, as an administrator sees it.
 *
 * <h2>Contact details are absent, and that is the design</h2>
 * There is no email on this page. Reading it needs `admin:user:contact:read:case`, a justification, and
 * it writes an audit row naming the field — so folding it in here would mean every page view recorded a
 * contact access, which would make the audit trail useless for the thing it exists to catch. It is a
 * separate route and, for now, a deliberate omission from this screen rather than a button that mostly
 * returns 403.
 *
 * <h2>The audit panel is scoped to this account</h2>
 * `targetUserId` rather than a global feed: what a reviewer wants on this screen is "what has been done
 * to this person", and it is the fastest way to see that somebody else already actioned it.
 */
export default async function AccountPage({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = await params;

  let detail: AccountDetail;
  try {
    detail = await api<AccountDetail>(`/api/v1/admin/users/${encodeURIComponent(userId)}`);
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 404) {
        notFound();
      }
      if (error.isForbidden) {
        return (
          <Panel title="Account">
            <NoAccess permission="admin:user:read" />
          </Panel>
        );
      }
      return (
        <Panel title="Account">
          <ErrorState message={error.message} requestId={error.requestId} />
        </Panel>
      );
    }
    throw error;
  }

  // Independently permissioned, so a 403 degrades this panel and not the page.
  const history = await apiOrForbidden<AuditEntry[]>(
    `/api/v1/admin/audit?targetUserId=${encodeURIComponent(userId)}&limit=20`,
  );

  const account = detail.account;

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">@{account.handle}</h1>
        <span className={accountStatePill(account.state)}>{humanise(account.state)}</span>
        {account.staff ? (
          <span className="nx-pill-neutral" title="Has held a staff role at some point">
            staff
          </span>
        ) : null}
        <Link href="/users" className="nx-btn-ghost ml-auto">
          Back to search
        </Link>
      </div>

      <div className="grid gap-24 lg:grid-cols-[2fr_1fr]">
        <div className="min-w-0">
          <Panel title="Account" description={account.userId}>
            <dl className="grid gap-12 p-16 text-sm sm:grid-cols-2">
              <Field label="Display name">{account.displayName}</Field>
              <Field label="State">{humanise(account.state)}</Field>
              <Field label="Type">{account.accountType ?? '—'}</Field>
              <Field label="Age band">{humanise(account.ageBand)}</Field>
              <Field label="Region">{account.region ?? '—'}</Field>
              <Field label="Locale">{account.locale ?? '—'}</Field>
              <Field label="Registered">{timestamp(account.createdAt)}</Field>
              {/*
                Labelled "last request", not "last active". last_active_at moves on any authenticated
                request, so calling it activity invites it to be read as engagement.
              */}
              <Field label="Last request">{timestamp(account.lastActiveAt)}</Field>
              <Field label="Restricted processing">
                {account.restrictedProcessing ? 'yes' : 'no'}
              </Field>
            </dl>
          </Panel>

          <Panel
            title="Live sessions"
            description="No token material, and city-level location only."
          >
            {detail.sessions.length === 0 ? (
              <Empty>No live sessions.</Empty>
            ) : (
              <table className="nx-table">
                <thead>
                  <tr>
                    <th scope="col">Session</th>
                    <th scope="col">Platform</th>
                    <th scope="col">Signed in with</th>
                    <th scope="col">Location</th>
                    <th scope="col">Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.sessions.map((session) => (
                    <tr key={session.sessionId}>
                      <td title={session.sessionId} className="nx-num">
                        {shortId(session.sessionId)}
                      </td>
                      <td>
                        {session.platform ?? '—'}
                        {session.appVersion ? (
                          <span className="text-text-subtle"> {session.appVersion}</span>
                        ) : null}
                      </td>
                      <td>
                        {/*
                          The most useful single signal when judging whether a session is the
                          attacker's: a password-only session next to a passkey one is the anomaly.
                        */}
                        {session.authMethods.length === 0 ? (
                          '—'
                        ) : (
                          <span
                            className={
                              session.authMethods.includes('webauthn')
                                ? 'nx-pill-success'
                                : session.authMethods.includes('otp')
                                  ? 'nx-pill-neutral'
                                  : 'nx-pill-warning'
                            }
                          >
                            {session.authMethods.join(' + ')}
                          </span>
                        )}
                      </td>
                      <td>{session.approximateCity ?? '—'}</td>
                      <td>{timestamp(session.lastSeenAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>

          <Panel
            title="What has been done to this account"
            description="Audit rows naming this account as the subject."
          >
            {history === null ? (
              <NoAccess permission="audit:log:search" />
            ) : history.length === 0 ? (
              <Empty hint="Only administrative and enforcement actions are recorded here, not the account's own activity.">
                Nothing recorded.
              </Empty>
            ) : (
              <ul className="divide-y divide-border">
                {history.map((entry) => (
                  <li key={entry.id} className="px-16 py-12 text-sm">
                    <div className="flex flex-wrap items-center gap-8">
                      <code className="rounded-sm bg-surface-sunken px-4 py-2 text-xs">
                        {entry.action}
                      </code>
                      <span className="text-text-muted">
                        by <span title={entry.actorId}>{shortId(entry.actorId)}</span>
                      </span>
                      <time
                        className="ml-auto text-xs text-text-subtle"
                        dateTime={entry.occurredAt}
                      >
                        {timestamp(entry.occurredAt)}
                      </time>
                    </div>
                    {entry.justification ? (
                      <p className="mt-4 text-text-muted">{entry.justification}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-24">
          <Panel title="Roles" description="Includes lapsed grants.">
            {detail.roles.length === 0 ? (
              <Empty>No roles.</Empty>
            ) : (
              <ul className="divide-y divide-border">
                {detail.roles.map((grant) => (
                  <li key={grant.grantId} className="px-16 py-12 text-sm">
                    <div className="flex items-center gap-8">
                      <span className="font-medium text-text">{grant.role}</span>
                      {grant.active ? (
                        <span className="nx-pill-success">active</span>
                      ) : (
                        <span className="nx-pill-neutral">lapsed</span>
                      )}
                    </div>
                    <p className="mt-2 text-xs text-text-muted">
                      granted {timestamp(grant.grantedAt)}
                      {grant.expiresAt
                        ? ` · expires ${timestamp(grant.expiresAt)}`
                        : ' · no expiry'}
                    </p>
                    {grant.justification ? (
                      <p className="mt-4 text-xs text-text-muted">{grant.justification}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <AccountStateForm
            userId={account.userId}
            handle={account.handle}
            currentState={account.state}
            liveSessions={detail.sessions.length}
          />
        </div>
      </div>
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-medium uppercase tracking-wide text-text-muted">{label}</dt>
      <dd className="mt-2 text-text">{children}</dd>
    </div>
  );
}
