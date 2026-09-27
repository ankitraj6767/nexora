import type { Metadata } from 'next';
import Link from 'next/link';
import { apiOrForbidden } from '@/lib/api';
import { shortId, timestamp } from '@/lib/format';
import type { AuditEntry } from '@/lib/types';
import { Panel, NoAccess, Empty } from '../Panel';
import { VerifyChain } from './VerifyChain';

export const metadata: Metadata = { title: 'Audit trail' };

/**
 * The audit trail.
 *
 * <h2>Reading this is itself a privileged, recorded action</h2>
 * `audit:log:search` is held by `SENIOR_MODERATOR`, `ADMIN` and `SUPER_ADMIN` and deliberately **not** by
 * `MODERATOR`, whose actions make up most of what the trail contains. The people whose work is recorded
 * are not the people who can search the record of it.
 *
 * <h2>The action filter is exact, not a pattern</h2>
 * The server matches `action` exactly. A pattern would let one request sweep the whole table, and the
 * point of gating this surface is that reading the trail is a bounded, attributable action rather than a
 * bulk export. The form offers a datalist of the actions that exist instead, which is the useful half of
 * what a wildcard would have given.
 */
const KNOWN_ACTIONS = [
  'admin.role.granted',
  'admin.role.revoked',
  'admin.account.state-changed',
  'admin.session.revoked',
  'admin.user.contact-read',
  'moderation.decision.created',
  'moderation.decision.confirmed',
  'moderation.appeal.decided',
  /*
   * Fallback rows. Audited routes whose handler writes no row of its own get one from
   * `AuditEnforcementInterceptor`, named after the route's permission with `.accessed` appended — and
   * carrying the justification header, which is where the flag editor's audit note lands.
   */
  'flags.write.accessed',
  'pages.verification.decide.any.accessed',
  'moderation.case.escalate.accessed',
  'appeals.appeal.assign.accessed',
  'admin.user.read.accessed',
];

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<{ action?: string; actorId?: string; targetUserId?: string }>;
}) {
  const { action, actorId, targetUserId } = await searchParams;

  const query = new URLSearchParams({ limit: '50' });
  if (action) {
    query.set('action', action);
  }
  if (actorId) {
    query.set('actorId', actorId);
  }
  if (targetUserId) {
    query.set('targetUserId', targetUserId);
  }

  const entries = await apiOrForbidden<AuditEntry[]>(`/api/v1/admin/audit?${query.toString()}`);

  return (
    <>
      <h1 className="mb-16 text-xl">Audit trail</h1>

      <Panel
        title="Integrity"
        description="Each row is hash-chained to the previous one in its shard."
      >
        <VerifyChain />
      </Panel>

      <Panel title="Search" description="Filters compose with AND. Newest first.">
        <form method="GET" className="flex flex-wrap items-end gap-12 p-16">
          <div className="min-w-48 flex-1">
            <label htmlFor="action" className="nx-label">
              Action
            </label>
            <input
              id="action"
              name="action"
              className="nx-input"
              defaultValue={action ?? ''}
              list="known-actions"
              placeholder="any"
            />
            {/* A datalist rather than a select: the list below is the actions that exist today, and a
                closed select would hide any action added later. */}
            <datalist id="known-actions">
              {KNOWN_ACTIONS.map((candidate) => (
                <option key={candidate} value={candidate} />
              ))}
            </datalist>
          </div>
          <div className="min-w-48 flex-1">
            <label htmlFor="actorId" className="nx-label">
              Actor id
            </label>
            <input
              id="actorId"
              name="actorId"
              className="nx-input"
              defaultValue={actorId ?? ''}
              placeholder="any"
            />
          </div>
          <div className="min-w-48 flex-1">
            <label htmlFor="targetUserId" className="nx-label">
              Subject account id
            </label>
            <input
              id="targetUserId"
              name="targetUserId"
              className="nx-input"
              defaultValue={targetUserId ?? ''}
              placeholder="any"
            />
          </div>
          <button type="submit" className="nx-btn-primary">
            Search
          </button>
        </form>
      </Panel>

      <Panel title="Entries" description={entries ? `${entries.length} row(s)` : undefined}>
        {entries === null ? (
          <NoAccess permission="audit:log:search" />
        ) : entries.length === 0 ? (
          <Empty hint="The action filter matches exactly — a partial name returns nothing rather than everything.">
            Nothing matched.
          </Empty>
        ) : (
          <ul className="divide-y divide-border">
            {entries.map((entry) => (
              <li key={entry.id} className="px-16 py-12 text-sm">
                <div className="flex flex-wrap items-center gap-8">
                  <code className="rounded-sm bg-surface-sunken px-4 py-2 text-xs">
                    {entry.action}
                  </code>
                  <span
                    className={entry.outcome === 'ALLOWED' ? 'nx-pill-neutral' : 'nx-pill-danger'}
                  >
                    {entry.outcome.toLowerCase()}
                  </span>
                  <span className="text-text-muted">
                    by <span title={entry.actorId}>{shortId(entry.actorId)}</span>
                    {entry.actorRoles.length > 0 ? ` (${entry.actorRoles.join(', ')})` : null}
                  </span>
                  <time className="ml-auto text-xs text-text-subtle" dateTime={entry.occurredAt}>
                    {timestamp(entry.occurredAt)}
                  </time>
                </div>

                {entry.targetUserId ? (
                  <p className="mt-4 text-text-muted">
                    subject{' '}
                    <Link
                      href={`/users/${entry.targetUserId}`}
                      className="nx-focusable rounded-sm text-accent-text underline"
                    >
                      {shortId(entry.targetUserId)}
                    </Link>
                  </p>
                ) : null}

                {entry.justification ? (
                  <p className="mt-4 whitespace-pre-wrap text-text">{entry.justification}</p>
                ) : null}

                {/*
                  before/after as parsed objects, rendered as a diff-ish pair. The server returns them
                  already parsed precisely so a client cannot render an unparsed blob and call it an
                  audit trail.
                */}
                {Object.keys(entry.afterState).length > 0 ? (
                  <dl className="mt-8 grid gap-4 text-xs sm:grid-cols-2">
                    <div>
                      <dt className="font-medium text-text-muted">before</dt>
                      <dd>
                        <code className="text-text-subtle">
                          {JSON.stringify(entry.beforeState)}
                        </code>
                      </dd>
                    </div>
                    <div>
                      <dt className="font-medium text-text-muted">after</dt>
                      <dd>
                        <code className="text-text">{JSON.stringify(entry.afterState)}</code>
                      </dd>
                    </div>
                  </dl>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
