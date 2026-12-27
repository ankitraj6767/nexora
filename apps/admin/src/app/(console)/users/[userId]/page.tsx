import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { apiOrForbidden } from '@/lib/api';
import { accountStatePill, humanise, shortId, timestamp } from '@/lib/format';
import { param } from '@/lib/read';
import type { RoleDescription } from '@/lib/types';
import { Panel, Empty, ErrorState, ReadFailure } from '../../Panel';
import { StaffAccessControls } from '../../staff/StaffAccessControls';
import { activeStaffRoles } from '../../staff/standing';
import { AccountStateForm } from './AccountStateForm';
import { AccountSessionRead } from './AccountSessionRead';
import { ContactReveal } from './ContactReveal';
import { RolesPanel } from './RolesPanel';
import { SessionsPanel } from './SessionsPanel';
import { readAccountDetail, readAccountSelf } from './account-detail-read';
import { readAccountReports } from '../../reports/report-read';
import { readAccountAudit } from './account-audit-read';

export const metadata: Metadata = { title: 'Account' };

/**
 * One account, as an administrator sees it.
 *
 * <h2>Contact details are behind a button, and that is the design</h2>
 * Reading an email needs `admin:user:contact:read:case`, a justification, and writes an audit row naming
 * the field — so folding it into the page load would record a contact access on every view, which would
 * make the audit trail useless for the thing it exists to catch. `ContactReveal` makes it a separate,
 * written, confirmed act whose result lives only in that component.
 *
 * <h2>Every control is live, and every refusal is the server's</h2>
 * Session revocation, state changes, role grants and revocations, staff disable/re-enable and the contact
 * read each call a real route. None is hidden by a role the console guessed: a reviewer without the permission sees the control,
 * presses it, and reads the server's refusal with the permission named. State changes and grants are
 * step-up protected server-side, and the step-up prompt appears only when the server asks.
 *
 * <h2>Reports against the account load on request</h2>
 * `GET /moderation/reports?subjectUserId=` (`reports:report:read:any`) lists every report whose subject
 * is this account — metadata only, no reporter identity or text — cursor-paged. It is an audited list
 * read, so it loads when the reviewer asks (`?reports=show`) rather than on every account view, for the
 * same reason the risk read below is a link.
 *
 * <h2>What this screen cannot show</h2>
 * The account's strike ledger. The only per-account strike read is the `SubjectContext` on a case,
 * reachable from a case rather than from an account; there is no strike endpoint. Until there is, the
 * audit panel below — filtered to decisions — is the honest substitute, and it is labelled as that
 * rather than dressed up as a history.
 *
 * <h2>The audit panel is scoped to this account</h2>
 * `targetUserId` rather than a global feed: what a reviewer wants on this screen is "what has been done
 * to this person", and it is the fastest way to see that somebody else already actioned it.
 */
export default async function AccountPage({
  params,
  searchParams,
}: {
  params: Promise<{ userId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { userId } = await params;
  const raw = await searchParams;
  // The reports list is an audited read, so it loads when asked for rather than with every account view.
  const showReports = param(raw.reports) === 'show';
  const reportsCursor = param(raw.reportsCursor);

  const receipt = await readAccountDetail(userId);
  if (receipt.status === 'not-found') notFound();
  if (receipt.status !== 'ok') {
    return (
      <Panel title="Account">
        <ReadFailure result={receipt} permission="admin:user:read" />
      </Panel>
    );
  }
  const detail = receipt.data;

  // Independently permissioned, so a 403 degrades each panel and not the page.
  const [history, matrix, me, reports] = await Promise.all([
    readAccountAudit(detail.account.userId),
    apiOrForbidden<RoleDescription[]>('/api/v1/admin/permissions'),
    readAccountSelf(),
    showReports ? readAccountReports(detail.account.userId, reportsCursor) : Promise.resolve(null),
  ]);

  const account = detail.account;
  const staffRoles = activeStaffRoles(detail.roles);
  // The newest staff disable/enable in the (already loaded) audit rows, when the reviewer can read them.
  // A hint beside the control, not its condition: there is no read of the disablement itself.
  const lastStaffChange =
    history.status === 'ok'
      ? history.data.find(
          (entry) =>
            entry.outcome === 'ALLOWED' &&
            (entry.action === 'admin.staff.disabled' || entry.action === 'admin.staff.enabled'),
        )
      : undefined;

  return (
    <AccountSessionRead
      key={account.userId}
      userId={account.userId}
      serverSessions={detail.sessions}
    >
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
            <SessionsPanel
              userId={account.userId}
              handle={account.handle}
              sessions={detail.sessions}
            />
          </Panel>

          <Panel
            title="What has been done to this account"
            description="Recent audit rows naming this account as the subject. An allowed, denied or failed outcome is shown as recorded."
            action={
              history.status === 'ok' ? (
                <div className="flex flex-wrap gap-8">
                  <Link
                    href={`/audit?targetUserId=${encodeURIComponent(account.userId)}&action=moderation.decision.created`}
                    className="nx-btn-ghost"
                  >
                    Moderation decisions
                  </Link>
                  <Link
                    href={`/audit?targetUserId=${encodeURIComponent(account.userId)}`}
                    className="nx-btn-ghost"
                  >
                    Full trail
                  </Link>
                </div>
              ) : null
            }
          >
            {history.status !== 'ok' ? (
              <ReadFailure result={history} permission="audit:log:search" />
            ) : history.data.length === 0 ? (
              <Empty hint="Only administrative and enforcement actions are recorded here, not the account's own activity.">
                Nothing recorded.
              </Empty>
            ) : (
              <ul className="divide-y divide-border">
                {history.data.map((entry) => (
                  <li key={entry.id} className="px-16 py-12 text-sm">
                    <div className="flex flex-wrap items-center gap-8">
                      <code className="rounded-sm bg-surface-sunken px-4 py-2 text-xs">
                        {entry.action}
                      </code>
                      <span
                        className={
                          entry.outcome === 'ALLOWED' ? 'nx-pill-neutral' : 'nx-pill-danger'
                        }
                      >
                        {humanise(entry.outcome)}
                      </span>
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

          <Panel
            title="Reports against this account"
            description="Reports whose subject is this account and available under your current reviewer scope, newest first. Metadata only: who reported, and what they wrote, are never shown here."
          >
            {reports === null ? (
              <div className="space-y-8 p-16 text-sm">
                <p className="text-text-muted">
                  Not loaded with the page: listing reports is recorded in the audit trail, so it
                  happens when you ask. Needs <code>reports:report:read:any</code>.
                </p>
                {/* An explicit document GET: don't let a prefetch issue an audited report read. */}
                <form action={`/users/${encodeURIComponent(account.userId)}`} method="get">
                  <input type="hidden" name="reports" value="show" />
                  <button type="submit" className="nx-btn-secondary">
                    Show reports against @{account.handle}
                  </button>
                </form>
              </div>
            ) : reports.status !== 'ok' ? (
              <>
                <ReadFailure
                  result={reports}
                  permission="reports:report:read:any"
                  notFound="The requested report page is unavailable."
                />
                {reports.status !== 'forbidden' && reportsCursor ? (
                  <AccountReportsPager
                    userId={account.userId}
                    cursor={reportsCursor}
                    nextCursor={null}
                    endKnown={false}
                  />
                ) : null}
              </>
            ) : (
              <>
                {reports.data.items.length === 0 ? (
                  <Empty hint="Reports outside your current reviewer scope are excluded by the server.">
                    No reports available to you on this page.
                  </Empty>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="nx-table">
                      <caption className="sr-only">Reports against @{account.handle}</caption>
                      <thead>
                        <tr>
                          <th scope="col">Reported</th>
                          <th scope="col">Reason</th>
                          <th scope="col">Status</th>
                          <th scope="col">Case</th>
                          <th scope="col">Filed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reports.data.items.map((report) => (
                          <tr key={report.reportId}>
                            <td>
                              {humanise(report.targetType)}{' '}
                              <span className="text-xs text-text-subtle" title={report.targetId}>
                                {shortId(report.targetId)}
                              </span>
                            </td>
                            <td>{humanise(report.reason)}</td>
                            <td>
                              {report.withdrawn ? (
                                <span className="nx-pill-neutral">withdrawn</span>
                              ) : (
                                humanise(report.status)
                              )}
                            </td>
                            <td>
                              {report.caseId ? (
                                <Link
                                  href={`/cases/${report.caseId}`}
                                  className="nx-focusable rounded-sm text-accent-text underline"
                                  title={report.caseId}
                                >
                                  {shortId(report.caseId)}
                                </Link>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="text-xs">{timestamp(report.createdAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <AccountReportsPager
                  userId={account.userId}
                  cursor={reportsCursor}
                  nextCursor={reports.data.nextCursor}
                />
              </>
            )}
          </Panel>
        </div>

        <div className="min-w-0 space-y-24">
          <Panel title="Roles" description="Includes lapsed grants.">
            <RolesPanel
              key={account.userId}
              userId={account.userId}
              handle={account.handle}
              grants={detail.roles}
              matrix={matrix}
            />
          </Panel>

          {/*
            Links rather than panels. The risk read and the data-request list are both audited routes, so
            loading them with this page would record a risk review and a data-request read every time anybody
            opened an account for any reason. Following a link is the deliberate, recorded act.
          */}
          <Panel title="Review" description="Each opens its own screen; the risk read is audited.">
            <ul className="space-y-4 p-16 text-sm">
              <li>
                <Link
                  href={`/security/accounts/${encodeURIComponent(account.userId)}`}
                  className="nx-focusable rounded-sm text-accent-text underline"
                >
                  Risk score and security signals
                </Link>
              </li>
              <li>
                <Link
                  href={`/moderation-history?targetUserId=${encodeURIComponent(account.userId)}`}
                  className="nx-focusable rounded-sm text-accent-text underline"
                >
                  Moderation decisions about this account
                </Link>
              </li>
              <li>
                <Link
                  href={`/approvals?status=ALL&targetUserId=${encodeURIComponent(account.userId)}`}
                  className="nx-focusable rounded-sm text-accent-text underline"
                >
                  Two-person approvals (and request a gated grant or ban)
                </Link>
              </li>
              <li>
                <Link
                  href={`/data-requests?userId=${encodeURIComponent(account.userId)}`}
                  className="nx-focusable rounded-sm text-accent-text underline"
                >
                  Export and deletion requests
                </Link>
              </li>
            </ul>
          </Panel>

          {account.staff || staffRoles.length > 0 ? (
            <Panel
              title="Staff access"
              description="Disabling removes every staff role and ends every session; the person keeps their account."
            >
              <div className="space-y-8 p-16">
                {lastStaffChange ? (
                  <p className="text-xs text-text-muted">
                    Last change:{' '}
                    {lastStaffChange.action === 'admin.staff.disabled' ? 'disabled' : 're-enabled'}{' '}
                    {timestamp(lastStaffChange.occurredAt)} by{' '}
                    <span title={lastStaffChange.actorId}>{shortId(lastStaffChange.actorId)}</span>.
                  </p>
                ) : null}
                {me.status === 'ok' ? (
                  <StaffAccessControls
                    userId={account.userId}
                    handle={account.handle}
                    activeStaffRoles={staffRoles}
                    self={account.userId.toLowerCase() === me.data.toLowerCase()}
                  />
                ) : (
                  <ErrorState message="Current reviewer identity is not confirmed. Reload the account before managing staff access." />
                )}
              </div>
            </Panel>
          ) : null}

          <Panel
            title="Contact details"
            description="Not loaded with the page. Reading them is a recorded, justified act."
          >
            <ContactReveal userId={account.userId} handle={account.handle} />
          </Panel>

          <AccountStateForm
            userId={account.userId}
            handle={account.handle}
            currentState={account.state}
          />
        </div>
      </div>
    </AccountSessionRead>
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

/** These are audited reads. A document GET form waits for an explicit click, never Link prefetch. */
function AccountReportsPager({
  userId,
  cursor,
  nextCursor,
  endKnown = true,
}: {
  userId: string;
  cursor?: string;
  nextCursor: string | null;
  endKnown?: boolean;
}) {
  if (!cursor && !nextCursor) return null;
  const action = `/users/${encodeURIComponent(userId)}`;
  return (
    <nav
      aria-label="Report pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {cursor ? (
        <form method="get" action={action}>
          <input type="hidden" name="reports" value="show" />
          <button type="submit" className="nx-btn-ghost">
            Back to the first page
          </button>
        </form>
      ) : null}
      {nextCursor ? (
        <form method="get" action={action} className="ml-auto">
          <input type="hidden" name="reports" value="show" />
          <input type="hidden" name="reportsCursor" value={nextCursor} />
          <button type="submit" className="nx-btn-secondary">
            Next page
          </button>
        </form>
      ) : endKnown ? (
        <span className="ml-auto text-xs text-text-subtle">End of the available list.</span>
      ) : null}
    </nav>
  );
}
