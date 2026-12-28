import type { Metadata } from 'next';
import Link from 'next/link';
import { shortId, shortTimestamp } from '@/lib/format';
import { checkedLinkFilters, readLinkList } from './link-list-read';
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
  const filters = checkedLinkFilters(raw);
  const { verdict, q, cursor } = filters ?? {};
  const list = filters ? await readLinkList(filters) : null;

  return (
    <>
      <div className="mb-16 flex flex-wrap items-center gap-12">
        <h1 className="text-xl">Link reputation</h1>
        <Link href="/security" className="nx-btn-ghost ml-auto">
          Security review
        </Link>
      </div>

      {list?.status === 'ok' ? (
        <Panel title="Check a link" description="What a link would be judged as right now.">
          <LinkCheck />
        </Panel>
      ) : null}

      <Panel
        title="Entries"
        description="Stored entries, including expired ones. Use Check a link for a current decision."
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
              <input id="q" name="q" className="nx-input" defaultValue={q ?? ''} maxLength={253} />
            </div>
            <button type="submit" className="nx-btn-secondary">
              Filter
            </button>
          </form>
        }
      >
        {!list ? (
          <>
            <p role="alert" className="p-16 text-sm">
              Choose valid link entry filters.
            </p>
            <Link href="/security/links" className="nx-btn-secondary m-16">
              Back to first page
            </Link>
          </>
        ) : list.status !== 'ok' ? (
          <>
            <ReadFailure result={list} permission="security:blocklist:write" />
            {cursor ? (
              <Link href="/security/links" className="nx-btn-secondary m-16">
                Back to first page
              </Link>
            ) : null}
          </>
        ) : (
          <>
            {list.data.items.length === 0 ? (
              <Empty>
                {cursor ? 'No entries on this page.' : 'No entries match these filters.'}
              </Empty>
            ) : (
              <ul className="divide-y divide-border">
                {list.data.items.map((entry) => (
                  <li key={entry.id} className="px-16 py-12 text-sm">
                    <div className="flex flex-wrap items-center gap-8">
                      <code className="font-medium text-text">{entry.domain}</code>
                      <span className={verdictPill(entry.verdict)}>
                        Stored: {entry.verdict.toLowerCase()}
                      </span>
                      <span className="text-text-muted">{entry.reason}</span>
                      <span className="ml-auto text-xs text-text-subtle">
                        {entry.expiresAt ? `expiry ${shortTimestamp(entry.expiresAt)} · ` : ''}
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
            )}
            <CursorPager
              path="/security/links"
              params={{ verdict, q, cursor }}
              nextCursor={list.data.nextCursor}
            />
          </>
        )}
      </Panel>

      {list?.status === 'ok' ? (
        <Panel
          title="Add an entry"
          description="Audited. An existing domain is refused — edit it instead."
        >
          <AddLinkEntry />
        </Panel>
      ) : null}
    </>
  );
}
