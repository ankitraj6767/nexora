import type { Metadata } from 'next';
import Link from 'next/link';
import { deadlineLabel, humanise, shortId, timestamp } from '@/lib/format';
import { param } from '@/lib/read';
import type { ApprovalStatus } from '@/lib/types';
import { Empty, Panel, ReadFailure } from '../Panel';
import { ApprovalControls } from './ApprovalControls';
import { RequestForms } from './RequestForms';
import { readAccountSelf } from '../users/[userId]/account-detail-read';
import { APPROVAL_STATUSES, readApprovalList } from './approval-list-read';

export const metadata: Metadata = { title: 'Approvals' };

function statusPill(status: ApprovalStatus): string {
  switch (status) {
    case 'PENDING':
      return 'nx-pill-warning';
    case 'APPROVED':
      return 'nx-pill-success';
    case 'REJECTED':
      return 'nx-pill-danger';
    default:
      return 'nx-pill-neutral';
  }
}

/**
 * The two-person approval queue.
 *
 * Granting TRUST_SAFETY_ADMIN, ADMIN or SUPER_ADMIN, and banning from the console, are refused on their
 * direct routes with `APPROVAL_REQUIRED`: one person asks here, a second approves, and the approval
 * carries the action out in the same transaction. A request lapses after 24 hours.
 *
 * <h2>Who sees what</h2>
 * Listing needs any of `admin:approval:grant`, `admin:role:grant` or `admin:user:state:write`. Deciding
 * needs `admin:approval:grant` plus the action's own permission, and the grant ceiling applies — so an
 * ADMIN cannot approve a SUPER_ADMIN grant. Those refusals are the server's; the console only withholds
 * Approve and Reject from the requester, which is identity rather than role.
 *
 * Every write here needs a role that requires a passkey, so on a TOTP session every control resolves to a
 * named refusal — which is the correct rendering, not a bug.
 */
export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  // PENDING by default: the queue is what somebody opening this screen came for. "All" is explicit.
  const statusParam = param(raw.status);
  const status = statusParam === 'ALL' ? undefined : (statusParam ?? 'PENDING');
  const targetUserId = param(raw.targetUserId);
  const cursor = param(raw.cursor);

  const [list, me] = await Promise.all([
    readApprovalList({ status, targetUserId }, cursor),
    readAccountSelf(),
  ]);
  const actor = me.status === 'ok' ? me.data : null;
  const filters = { status: statusParam ?? 'PENDING', targetUserId };

  return (
    <>
      <h1 className="mb-16 text-xl">Approvals</h1>

      <Panel
        title="Requests"
        description="Newest first. A pending request lapses 24 hours after it was made."
        action={
          <form method="GET" className="flex flex-wrap items-end gap-8">
            <div>
              <label htmlFor="status" className="nx-label">
                Status
              </label>
              <select
                id="status"
                name="status"
                className="nx-input"
                defaultValue={statusParam ?? 'PENDING'}
              >
                {status && !(APPROVAL_STATUSES as readonly string[]).includes(status) ? (
                  <option value={status} disabled>
                    Invalid status
                  </option>
                ) : null}
                {APPROVAL_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {humanise(value)}
                  </option>
                ))}
                <option value="ALL">All</option>
              </select>
            </div>
            <div>
              <label htmlFor="targetUserId" className="nx-label">
                Account id
              </label>
              <input
                id="targetUserId"
                name="targetUserId"
                className="nx-input"
                defaultValue={targetUserId ?? ''}
                placeholder="any"
              />
            </div>
            <button type="submit" className="nx-btn-secondary">
              Filter
            </button>
          </form>
        }
      >
        {list.status !== 'ok' ? (
          <ReadFailure
            result={list}
            permission="admin:approval:grant, admin:role:grant or admin:user:state:write"
          />
        ) : list.data.items.length === 0 ? (
          <Empty hint="Requests are made below, or arrive when a direct grant or ban answers APPROVAL_REQUIRED.">
            {status
              ? `No ${status.toLowerCase()} requests on this page.`
              : 'No requests on this page.'}
          </Empty>
        ) : (
          <>
            <ul className="divide-y divide-border">
              {list.data.items.map((approval) => {
                const lapse = deadlineLabel(approval.expiresAt);
                return (
                  <li key={approval.id} className="space-y-8 px-16 py-12 text-sm">
                    <div className="flex flex-wrap items-center gap-8">
                      <span className="font-medium text-text">
                        {approval.action === 'ROLE_GRANT'
                          ? `Grant ${humanise(approval.role)}`
                          : 'Ban account'}
                      </span>
                      <span className={statusPill(approval.status)}>
                        {humanise(approval.status)}
                      </span>
                      <span className="text-text-muted">
                        for{' '}
                        <Link
                          href={`/users/${approval.targetUserId}`}
                          prefetch={false}
                          className="nx-focusable rounded-sm text-accent-text underline"
                          title={approval.targetUserId}
                        >
                          {shortId(approval.targetUserId)}
                        </Link>
                        , asked by{' '}
                        <span title={approval.requesterId}>
                          {approval.requesterId === actor ? 'you' : shortId(approval.requesterId)}
                        </span>
                      </span>
                      <time
                        className="ml-auto text-xs text-text-subtle"
                        dateTime={approval.createdAt}
                      >
                        {timestamp(approval.createdAt)}
                      </time>
                    </div>
                    <p className="whitespace-pre-wrap text-text">{approval.justification}</p>
                    <dl className="flex flex-wrap gap-16 text-xs text-text-muted">
                      {approval.grantExpiresAt ? (
                        <div>
                          <dt className="inline">Grant would expire: </dt>
                          <dd className="inline">{timestamp(approval.grantExpiresAt)}</dd>
                        </div>
                      ) : null}
                      {approval.status === 'PENDING' ? (
                        <div>
                          <dt className="inline">Request </dt>
                          <dd className={`inline ${lapse.overdue ? 'text-danger' : ''}`}>
                            lapses {lapse.label.replace(/^due /, '')}
                          </dd>
                        </div>
                      ) : null}
                      {approval.decidedAt ? (
                        <div>
                          <dt className="inline">Decided: </dt>
                          <dd className="inline">
                            {timestamp(approval.decidedAt)}
                            {approval.deciderId ? ` by ${shortId(approval.deciderId)}` : ''}
                          </dd>
                        </div>
                      ) : null}
                      {approval.executedAt ? (
                        <div>
                          <dt className="inline">Carried out: </dt>
                          <dd className="inline">{timestamp(approval.executedAt)}</dd>
                        </div>
                      ) : null}
                    </dl>
                    {approval.decisionNote ? (
                      <p className="text-xs text-text-muted">Note: {approval.decisionNote}</p>
                    ) : null}
                    {approval.status === 'PENDING' && actor ? (
                      <details>
                        <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
                          {approval.requesterId === actor ? 'Withdraw' : 'Decide'}
                        </summary>
                        <div className="mt-8 rounded-md border border-border p-12">
                          <ApprovalControls approval={approval} actor={actor} />
                        </div>
                      </details>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {list.status !== 'forbidden' ? (
          <ApprovalPager
            filters={filters}
            cursor={cursor}
            next={list.status === 'ok' ? list.data.nextCursor : null}
          />
        ) : null}
        {!actor ? (
          <p role="status" className="px-16 py-8 text-sm text-text-muted">
            Current reviewer identity is not confirmed. Approval controls are unavailable.
          </p>
        ) : null}
      </Panel>

      <Panel
        title="Make a request"
        description="Needs admin:role:grant for a grant or admin:user:state:write for a ban, and a fresh second factor."
      >
        {actor ? (
          <RequestForms targetUserId={targetUserId} actor={actor} />
        ) : (
          <p className="px-16 py-8 text-sm text-text-muted">
            Refresh to confirm your current account before making a request.
          </p>
        )}
      </Panel>
    </>
  );
}

function ApprovalPager({
  filters,
  cursor,
  next,
}: {
  filters: Record<string, string | undefined>;
  cursor?: string;
  next: string | null;
}) {
  if (!cursor && !next) return null;
  const fields = Object.entries(filters)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />);
  return (
    <nav
      aria-label="Approval pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {cursor ? (
        <form action="/approvals" method="get">
          {fields}
          <button type="submit" className="nx-btn-ghost">
            Back to the first page
          </button>
        </form>
      ) : null}
      {next ? (
        <form action="/approvals" method="get" className="ml-auto">
          {fields}
          <input type="hidden" name="cursor" value={next} />
          <button type="submit" className="nx-btn-secondary">
            Next page
          </button>
        </form>
      ) : null}
    </nav>
  );
}
