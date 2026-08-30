import type { Metadata } from 'next';
import Link from 'next/link';
import { apiOrForbidden } from '@/lib/api';
import { accountStatePill, humanise, shortTimestamp } from '@/lib/format';
import type { AccountState, AdminAccount } from '@/lib/types';
import { Panel, NoAccess, Empty } from '../Panel';

export const metadata: Metadata = { title: 'Accounts' };

const STATES: AccountState[] = [
  'ACTIVE',
  'PENDING_VERIFICATION',
  'DEACTIVATED',
  'SUSPENDED',
  'BANNED',
  'DELETION_PENDING',
  'DELETED',
];

/**
 * Account search.
 *
 * <h2>A search term is required, and there is no "list all"</h2>
 * The server refuses a term under two characters and escapes the LIKE wildcards, so `%` matches nothing
 * rather than the whole table. This screen does not offer an unfiltered listing either. Enumerating the
 * account table is the capability `THREAT_MODEL.md` T-15 exists to deny; the permission is what makes
 * search *permitted*, and requiring a term is what keeps it from being a bulk export.
 *
 * <h2>Unlike every product surface, this returns accounts in any state</h2>
 * That is the point of it — the accounts an administrator needs are disproportionately the suspended and
 * banned ones, which is exactly why `searchByPrefix` (which hard-codes `ACTIVE`) could not be reused.
 * The state filter is offered rather than defaulted, so nothing is hidden unless somebody asks.
 */
export default async function UsersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; state?: string }>;
}) {
  const { q, state } = await searchParams;
  const term = (q ?? '').trim();
  const stateFilter = STATES.includes(state as AccountState) ? (state as AccountState) : undefined;

  const results =
    term.length >= 2
      ? await apiOrForbidden<AdminAccount[]>(
          `/api/v1/admin/users?q=${encodeURIComponent(term)}` +
            (stateFilter ? `&state=${stateFilter}` : '') +
            '&limit=25',
        )
      : undefined;

  return (
    <>
      <h1 className="mb-16 text-xl">Accounts</h1>

      <Panel
        title="Search"
        description="Handle or display name, at least two characters. Returns accounts in every state."
      >
        {/*
          A GET form. The query belongs in the URL: a reviewer working a report needs to paste the
          search they ran into a ticket, and a POST would make that impossible.
        */}
        <form method="GET" className="flex flex-wrap items-end gap-12 p-16">
          <div className="min-w-48 flex-1">
            <label htmlFor="q" className="nx-label">
              Handle or name
            </label>
            {/* No autoFocus. This page renders a results table below the filters, so focusing the input
                on load moves focus before a screen reader has announced either the heading or the
                results — the reply composer in apps/web keeps its autoFocus because it is focused in
                response to a click, which is a different thing. One Tab press is a fair trade. */}
            <input
              id="q"
              name="q"
              className="nx-input"
              defaultValue={term}
              minLength={2}
              required
            />
          </div>
          <div>
            <label htmlFor="state" className="nx-label">
              State
            </label>
            <select id="state" name="state" className="nx-input" defaultValue={stateFilter ?? ''}>
              <option value="">Any</option>
              {STATES.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {humanise(candidate)}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="nx-btn-primary">
            Search
          </button>
        </form>
      </Panel>

      {results === undefined ? (
        <Panel title="Results">
          <Empty hint="Enumerating the account table is not offered; a term is required.">
            Enter at least two characters to search.
          </Empty>
        </Panel>
      ) : results === null ? (
        <Panel title="Results">
          <NoAccess permission="admin:user:search" />
        </Panel>
      ) : (
        <Panel
          title="Results"
          description={`${results.length} account(s)${results.length === 25 ? ', showing the first 25' : ''}`}
        >
          {results.length === 0 ? (
            <Empty hint="Wildcards are escaped, so % and _ match themselves.">
              Nothing matched “{term}”.
            </Empty>
          ) : (
            <table className="nx-table">
              <thead>
                <tr>
                  <th scope="col">Handle</th>
                  <th scope="col">Name</th>
                  <th scope="col">State</th>
                  <th scope="col">Staff</th>
                  <th scope="col">Registered</th>
                  <th scope="col">Last request</th>
                </tr>
              </thead>
              <tbody>
                {results.map((account) => (
                  <tr key={account.userId}>
                    <td>
                      <Link
                        href={`/users/${account.userId}`}
                        className="nx-focusable rounded-sm font-medium text-accent-text underline"
                      >
                        @{account.handle}
                      </Link>
                    </td>
                    <td>{account.displayName}</td>
                    <td>
                      <span className={accountStatePill(account.state)}>
                        {humanise(account.state)}
                      </span>
                    </td>
                    <td>
                      {/*
                        `staff` on the user row means "has been staff": UserEntity.markStaff only ever
                        sets it. Labelled accordingly so nobody reads it as current access — the roles
                        panel on the detail screen is the authority for that.
                      */}
                      {account.staff ? (
                        <span className="nx-pill-neutral" title="Has held a staff role">
                          staff
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>{shortTimestamp(account.createdAt)}</td>
                    <td>{shortTimestamp(account.lastActiveAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      )}
    </>
  );
}
