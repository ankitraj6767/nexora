import type { Metadata } from 'next';
import Link from 'next/link';
import { shortId, shortTimestamp } from '@/lib/format';
import { param, queryOf, read } from '@/lib/read';
import type { LinkReputationEntry, Page } from '@/lib/types';
import { CursorPager, Empty, Panel, ReadFailure } from '../../Panel';
import { AddLinkEntry, EditLinkEntry, LinkCheck } from './LinkTools';

export const metadata: Metadata = { title: 'Link reputation' };

function verdictPill(verdict: string): string {
  return verdict === 'BLOCKED'
    ? 'nx-pill-danger'
    : verdict === 'SUSPICIOUS'
      ? 'nx-pill-warning'
      : 'nx-pill-success';
}

/**
 * The link reputation list: domains marked blocked, suspicious or allowed.
 *
 * Every route here — including the read and the check — needs `security:blocklist:write`
 * (TRUST_SAFETY_ADMIN, OPERATIONS_ADMIN, ADMIN). The most specific matching entry decides, so an ALLOWED
 * subdomain beats a BLOCKED parent; the check tool shows which entry decides a given link.
 */
export default async function LinkReputationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const verdict = param(raw.verdict);
  const q = param(raw.q);
  const cursor = param(raw.cursor);
  const list = await read<Page<LinkReputationEntry>>(
    `/api/v1/admin/security/link-reputation${queryOf({ verdict, q, cursor, limit: '50' })}`,
  );

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">Link reputation</h1>
        <Link href="/security" className="nx-btn-ghost ml-auto">
          Security review
        </Link>
      </div>

      <Panel title="Check a link" description="What a link would be judged as right now.">
        <LinkCheck />
      </Panel>

      <Panel
        title="Entries"
        action={
          <form method="GET" className="flex flex-wrap items-end gap-8">
            <div>
              <label htmlFor="verdict" className="nx-label">
                Verdict
              </label>
              <select id="verdict" name="verdict" className="nx-input" defaultValue={verdict ?? ''}>
                <option value="">Any</option>
                <option value="BLOCKED">Blocked</option>
                <option value="SUSPICIOUS">Suspicious</option>
                <option value="ALLOWED">Allowed</option>
              </select>
            </div>
            <div>
              <label htmlFor="q" className="nx-label">
                Domain contains
              </label>
              <input id="q" name="q" className="nx-input" defaultValue={q ?? ''} />
            </div>
            <button type="submit" className="nx-btn-secondary">
              Filter
            </button>
          </form>
        }
      >
        {list.status !== 'ok' ? (
          <ReadFailure result={list} permission="security:blocklist:write" />
        ) : list.data.items.length === 0 ? (
          <Empty>No entries match.</Empty>
        ) : (
          <>
            <ul className="divide-y divide-border">
              {list.data.items.map((entry) => (
                <li key={entry.id} className="px-16 py-12 text-sm">
                  <div className="flex flex-wrap items-center gap-8">
                    <code className="font-medium text-text">{entry.domain}</code>
                    <span className={verdictPill(entry.verdict)}>
                      {entry.verdict.toLowerCase()}
                    </span>
                    <span className="text-text-muted">{entry.reason}</span>
                    <span className="ml-auto text-xs text-text-subtle">
                      {entry.expiresAt ? `expires ${shortTimestamp(entry.expiresAt)} · ` : ''}
                      added {shortTimestamp(entry.createdAt)} by{' '}
                      <span title={entry.createdBy}>{shortId(entry.createdBy)}</span>
                    </span>
                  </div>
                  <details className="mt-8">
                    <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
                      Edit {entry.domain}
                    </summary>
                    <div className="mt-8 rounded-md border border-border p-12">
                      <EditLinkEntry entry={entry} />
                    </div>
                  </details>
                </li>
              ))}
            </ul>
            <CursorPager
              path="/security/links"
              params={{ verdict, q, cursor }}
              nextCursor={list.data.nextCursor}
            />
          </>
        )}
      </Panel>

      <Panel
        title="Add an entry"
        description="Audited. An existing domain is refused — edit it instead."
      >
        <AddLinkEntry />
      </Panel>
    </>
  );
}
