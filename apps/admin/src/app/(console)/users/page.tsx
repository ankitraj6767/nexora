import type { Metadata } from 'next';
import Link from 'next/link';
import { accountStatePill, humanise, shortTimestamp } from '@/lib/format';
import { param } from '@/lib/read';
import { Panel, Empty, ReadFailure } from '../Panel';
import {
  ACCOUNT_SEARCH_PAGE_SIZE,
  SEARCH_STATES,
  readAccountSearch,
  validSearchState,
} from './account-search-read';

export const metadata: Metadata = { title: 'Accounts' };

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
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  const term = (param(raw.q) ?? '').trim();
  const state = param(raw.state);
  const before = param(raw.before);
  const stateValid = validSearchState(state);
  const results = term.length >= 2 ? await readAccountSearch(term, state, before) : undefined;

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
            <select id="state" name="state" className="nx-input" defaultValue={state ?? ''}>
              <option value="">Any</option>
              {!stateValid ? (
                <option value={state} disabled>
                  Invalid state filter
                </option>
              ) : null}
              {SEARCH_STATES.map((candidate) => (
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
      ) : results.status !== 'ok' ? (
        <Panel title="Results">
          <ReadFailure result={results} permission="admin:user:search" />
          {before && stateValid && results.status !== 'forbidden' ? (
            <SearchPager term={term} state={state} before={before} nextBefore={null} />
          ) : null}
        </Panel>
      ) : (
        <Panel
          title="Results"
          description={`Showing ${results.data.items.length} account(s) on this page (up to ${ACCOUNT_SEARCH_PAGE_SIZE}).`}
        >
          {results.data.items.length === 0 ? (
            <Empty hint="Wildcards are escaped, so % and _ match themselves.">
              {before ? 'No accounts matched on this page.' : <>Nothing matched “{term}”.</>}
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
                {results.data.items.map((account) => (
                  <tr key={account.userId}>
                    <td>
                      <Link
                        href={`/users/${account.userId}`}
                        prefetch={false}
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
          <SearchPager
            term={term}
            state={state}
            before={before}
            nextBefore={results.data.nextBefore}
          />
        </Panel>
      )}
    </>
  );
}

/** Explicit search continuation preserves term and state; never a bare list-all or guessed total. */
function SearchPager({
  term,
  state,
  before,
  nextBefore,
}: {
  term: string;
  state?: string;
  before?: string;
  nextBefore: string | null;
}) {
  if (!before && !nextBefore) return null;
  const fields = (
    <>
      <input type="hidden" name="q" value={term} />
      {state ? <input type="hidden" name="state" value={state} /> : null}
    </>
  );
  return (
    <nav
      aria-label="Account search pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {before ? (
        <form method="get" action="/users">
          {fields}
          <button type="submit" className="nx-btn-ghost">
            Back to the first page
          </button>
        </form>
      ) : null}
      {nextBefore ? (
        <form method="get" action="/users" className="ml-auto">
          {fields}
          <input type="hidden" name="before" value={nextBefore} />
          <button type="submit" className="nx-btn-secondary">
            Next page
          </button>
        </form>
      ) : null}
    </nav>
  );
}
