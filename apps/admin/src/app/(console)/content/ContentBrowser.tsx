'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ActionResult } from '@/lib/action-result';
import {
  BROWSE_STATES,
  BROWSE_TYPES,
  EMPTY_FILTERS,
  browsePermissionFor,
  browseHref,
  browseQuery,
  browseTypeLabel,
  caseHref,
  foldJustification,
  hasFilters,
  lookupHref,
  type BrowseFilters,
  type BrowseType,
  type ContentBrowsePage,
  type ContentBrowseRow,
} from '@/lib/content-browse';
import { humanise, severityPill, shortId, timestamp } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import { Feedback } from '../Confirm';
import { Empty, TableSkeleton } from '../Panel';
import { browseContent } from './browse-actions';

type FieldName = keyof BrowseFilters | 'type' | 'justification';

/**
 * The staff content browser: one tab per type, a filter bar, keyset paging, and rows that open the
 * existing snapshot lookup.
 *
 * <h2>Why every page is a deliberate, justified request</h2>
 * `GET /moderation/content/{type}` carries the lookup's permission and justification header and writes a
 * `moderation.content.listed` audit row per page. So nothing loads until the reviewer has written a reason
 * and pressed "Browse"; the reason stays in this component's state (never the URL) and is sent with each
 * explicit later page. Switching tabs retires the previous results and requires a new Browse action.
 *
 * <h2>Rows are metadata</h2>
 * The server sends no body, caption or name. "Open" goes to the lookup on this page, which reads the
 * content with its own justification and records the fields shown; "Case" goes to the newest open case,
 * or to the lookup of what a case would be opened on (a short video's companion post).
 *
 * <h2>The URL</h2>
 * The tab and the applied filters are mirrored into the query string (`BROWSE_PARAMS`), so Back from a row's
 * lookup, a reload or a shared link restores the form. The reason and the cursor are not: the form comes back
 * filled in and waits for a reason before reading anything.
 *
 * <h2>Paging</h2>
 * Forward keyset cursors, as everywhere in the console. "Previous page" replays the cursor that produced
 * the page before — the component keeps that history — rather than pretending the server can page back.
 * Cursors expire after an hour; an expired one is an error with "Back to the first page" beside it.
 */
export function ContentBrowser({
  initialType = 'POST',
  initialFilters = EMPTY_FILTERS,
  initialUrlProblem,
}: {
  /** From the URL (`browseFromParams`), so a reload, Back from a row or a shared link restores the form. */
  initialType?: BrowseType;
  initialFilters?: BrowseFilters;
  initialUrlProblem?: string;
}) {
  const [type, setType] = useState<BrowseType>(initialType);
  const [draft, setDraft] = useState<BrowseFilters>(initialFilters);
  const [applied, setApplied] = useState<BrowseFilters>(initialFilters);
  const [justification, setJustification] = useState('');
  const [page, setPage] = useState<ContentBrowsePage | null>(null);
  /** The cursor that produced each page loaded so far; the last one produced `page`. */
  const [history, setHistory] = useState<(string | null)[]>([]);
  const [failure, setFailure] = useState<ActionResult | null>(null);
  const [problem, setProblem] = useState<{ message: string; field: FieldName } | null>(null);
  const [pending, setPending] = useState(false);
  const [urlProblem, setUrlProblem] = useState(initialUrlProblem);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const reasonLength = justification.trim().length;

  /**
   * Mirrors the tab and the filters into the address bar, never the reason or a cursor (`BROWSE_PARAMS`).
   * `history.replaceState` rather than `router.replace`: Next.js keeps its router in step with it, and it
   * does not re-render the server page, which has nothing to fetch for the browser anyway.
   */
  function syncUrl(nextType: BrowseType, filters: BrowseFilters) {
    window.history.replaceState(null, '', browseHref(nextType, filters));
  }

  function load(
    nextType: BrowseType,
    filters: BrowseFilters,
    cursor: string | null,
    nextHistory: (string | null)[],
  ) {
    if (inFlight.current || urlProblem || !mounted.current) return;
    const reason = foldJustification(justification);
    if ('error' in reason) {
      setProblem({ message: reason.error, field: 'justification' });
      return;
    }
    const built = browseQuery(nextType, filters, cursor);
    if ('error' in built) {
      setProblem({ message: built.error, field: built.field });
      return;
    }
    setProblem(null);
    setFailure(null);
    setApplied(filters);
    inFlight.current = true;
    setPending(true);
    // Retire previous rows during a fresh native read; a refusal cannot leave stale evidence controls.
    setPage(null);
    void browseContent(nextType, filters, cursor, justification)
      .then((outcome) => {
        if (!mounted.current) return;
        if (
          outcome.page &&
          (outcome.page.nextCursor === null || !nextHistory.includes(outcome.page.nextCursor))
        ) {
          setPage(outcome.page);
          setHistory(nextHistory);
          setApplied(filters);
          syncUrl(nextType, filters);
        } else {
          setFailure(
            outcome.page
              ? {
                  error:
                    'The server returned a repeated continuation. Start again before browsing further.',
                }
              : outcome,
          );
          setHistory(nextHistory);
        }
      })
      .catch(() => {
        if (!mounted.current) return;
        setFailure({ error: 'We could not reach the API. Try again.' });
        setHistory(nextHistory);
      })
      .finally(() => {
        inFlight.current = false;
        if (!mounted.current) return;
        setPending(false);
      });
  }

  function selectType(next: BrowseType) {
    if (next === type || inFlight.current) {
      return;
    }
    // States differ per type, so the state filter is dropped; the rest carry over.
    const filters = { ...draft, state: '' };
    setType(next);
    setDraft(filters);
    syncUrl(next, filters);
    setPage(null);
    setHistory([]);
    setFailure(null);
    setProblem(null);
  }

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = BROWSE_TYPES.length - 1;
    const target =
      event.key === 'ArrowRight'
        ? index === last
          ? 0
          : index + 1
        : event.key === 'ArrowLeft'
          ? index === 0
            ? last
            : index - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (target === null) {
      return;
    }
    const next = BROWSE_TYPES[target];
    if (next === undefined) {
      return;
    }
    event.preventDefault();
    tabs.current[target]?.focus();
    selectType(next);
  }

  const invalid = (field: FieldName) => problem?.field === field;
  const describedBy = (field: FieldName, hint?: string) =>
    [hint, invalid(field) ? 'browse-problem' : undefined].filter(Boolean).join(' ') || undefined;
  function retireResults() {
    setPage(null);
    setHistory([]);
    setFailure(null);
    setProblem(null);
  }
  const set = (field: keyof BrowseFilters) => (value: string) => {
    if (inFlight.current) return;
    setDraft((current) => ({ ...current, [field]: value }));
    retireResults();
  };

  return (
    <div>
      <div
        role="tablist"
        aria-label="Content type"
        className="flex flex-wrap gap-4 border-b border-border px-16 pt-12"
      >
        {BROWSE_TYPES.map((value, index) => (
          <button
            key={value}
            ref={(element) => {
              tabs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`browse-tab-${value}`}
            aria-selected={value === type}
            aria-controls="browse-panel"
            tabIndex={value === type ? 0 : -1}
            className={`nx-focusable -mb-px min-h-[48px] rounded-t-md border-b-2 px-12 text-sm ${
              value === type
                ? 'border-accent font-semibold text-text'
                : 'border-transparent text-text-muted hover:text-text'
            }`}
            disabled={pending}
            onClick={() => selectType(value)}
            onKeyDown={(event) => onTabKey(event, index)}
          >
            {browseTypeLabel(value)}
          </button>
        ))}
      </div>

      <div id="browse-panel" role="tabpanel" aria-labelledby={`browse-tab-${type}`}>
        <form
          className="space-y-12 p-16"
          aria-busy={pending}
          onSubmit={(event) => {
            event.preventDefault();
            load(type, draft, null, [null]);
          }}
        >
          <p className="text-xs text-text-muted">
            Needs <code>{browsePermissionFor(type)}</code>. Each page is recorded in the audit trail
            with your reason. Rows show metadata only; open a row to read it.
          </p>
          <fieldset disabled={pending} className="space-y-12">
            <div className="grid gap-12 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label htmlFor="browse-state" className="nx-label">
                  State
                </label>
                <select
                  id="browse-state"
                  className="nx-input"
                  value={draft.state}
                  onChange={(event) => set('state')(event.target.value)}
                  aria-invalid={invalid('state')}
                  aria-describedby={describedBy('state')}
                >
                  <option value="">Any state</option>
                  {BROWSE_STATES[type].map((state) => (
                    <option key={state} value={state}>
                      {humanise(state)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="browse-open-case" className="nx-label">
                  Open case
                </label>
                <select
                  id="browse-open-case"
                  className="nx-input"
                  value={draft.openCase}
                  onChange={(event) => set('openCase')(event.target.value)}
                >
                  <option value="">Either</option>
                  <option value="yes">Has an open case</option>
                  <option value="no">No open case</option>
                </select>
              </div>
              <div>
                <label htmlFor="browse-labelled" className="nx-label">
                  Safety label
                </label>
                <select
                  id="browse-labelled"
                  className="nx-input"
                  value={draft.labelled}
                  onChange={(event) => set('labelled')(event.target.value)}
                >
                  <option value="">Either</option>
                  <option value="yes">Labelled</option>
                  <option value="no">Not labelled</option>
                </select>
              </div>
              <div>
                <label htmlFor="browse-author" className="nx-label">
                  {type === 'PAGE' || type === 'COMMUNITY' ? 'Owner id' : 'Author id'}
                </label>
                <input
                  id="browse-author"
                  className="nx-input font-mono"
                  value={draft.authorId}
                  onChange={(event) => set('authorId')(event.target.value)}
                  aria-invalid={invalid('authorId')}
                  aria-describedby={describedBy('authorId')}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div>
                <label htmlFor="browse-from" className="nx-label">
                  Created from (UTC)
                </label>
                <input
                  id="browse-from"
                  type="date"
                  className="nx-input"
                  value={draft.from}
                  onChange={(event) => set('from')(event.target.value)}
                  aria-invalid={invalid('from')}
                  aria-describedby={describedBy('from')}
                />
              </div>
              <div>
                <label htmlFor="browse-to" className="nx-label">
                  Created to (UTC, inclusive)
                </label>
                <input
                  id="browse-to"
                  type="date"
                  className="nx-input"
                  value={draft.to}
                  onChange={(event) => set('to')(event.target.value)}
                  aria-invalid={invalid('to')}
                  aria-describedby={describedBy('to')}
                />
              </div>
            </div>
            <div>
              <label htmlFor="browse-justification" className="nx-label">
                Why you are browsing (at least {JUSTIFICATION_MIN} characters)
              </label>
              <textarea
                id="browse-justification"
                className="nx-input"
                rows={2}
                maxLength={REASON_MAX}
                value={justification}
                onChange={(event) => {
                  if (!inFlight.current) {
                    setJustification(event.target.value);
                    retireResults();
                  }
                }}
                placeholder="Ticket or sweep reference and what you are looking for"
                aria-invalid={invalid('justification')}
                aria-describedby={describedBy('justification', 'browse-justification-hint')}
              />
              <p id="browse-justification-hint" className="mt-4 text-xs text-text-subtle">
                {reasonLength < JUSTIFICATION_MIN
                  ? `${JUSTIFICATION_MIN - reasonLength} more character(s) needed.`
                  : 'Sent with every page as the request’s justification and stored on its audit row.'}
              </p>
            </div>
          </fieldset>
          {urlProblem ? (
            <div role="alert" className="space-y-8 text-sm text-danger">
              <p>{urlProblem}</p>
              <button
                type="button"
                className="nx-btn-secondary"
                disabled={pending}
                onClick={() => {
                  setUrlProblem(undefined);
                  setDraft(EMPTY_FILTERS);
                  retireResults();
                  syncUrl(type, EMPTY_FILTERS);
                }}
              >
                Reset invalid browse filters
              </button>
            </div>
          ) : null}
          {problem ? (
            <p id="browse-problem" role="alert" className="text-sm text-danger">
              {problem.message}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-8">
            <button
              type="submit"
              className="nx-btn-secondary"
              disabled={reasonLength < JUSTIFICATION_MIN || pending || Boolean(urlProblem)}
            >
              {pending ? 'Loading…' : `Browse ${browseTypeLabel(type).toLowerCase()} and record`}
            </button>
            {hasFilters(draft) ? (
              <button
                type="button"
                className="nx-btn-ghost"
                onClick={() => {
                  setDraft(EMPTY_FILTERS);
                  retireResults();
                }}
                disabled={pending}
              >
                Clear filters
              </button>
            ) : null}
          </div>
        </form>

        {/* Each new read retires the preceding rows before another native receipt can be rendered. */}
        <div aria-live="polite" className="sr-only">
          {pending ? (page ? 'Loading' : '') : page ? `${page.items.length} row(s) shown` : ''}
        </div>

        {pending && !page ? (
          <div className="border-t border-border">
            <TableSkeleton rows={6} columns={6} />
          </div>
        ) : null}

        {failure ? (
          <div className="space-y-8 border-t border-border p-16">
            <Feedback result={failure} />
            <div className="flex flex-wrap gap-8">
              <button
                type="button"
                className="nx-btn-secondary"
                disabled={pending}
                onClick={() => {
                  const cursor = history.at(-1) ?? null;
                  load(type, applied, cursor, history.length ? history : [null]);
                }}
              >
                Try again
              </button>
              {history.length > 1 ? (
                <button
                  type="button"
                  className="nx-btn-ghost"
                  disabled={pending}
                  onClick={() => load(type, applied, null, [null])}
                >
                  Back to the first page
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {page ? (
          <BrowseResults
            page={page}
            filtered={hasFilters(applied)}
            pending={pending}
            onFirst={history.length > 1 ? () => load(type, applied, null, [null]) : undefined}
            onPrevious={
              history.length > 1
                ? () => load(type, applied, history.at(-2) ?? null, history.slice(0, -1))
                : undefined
            }
            onNext={
              page.nextCursor
                ? () => load(type, applied, page.nextCursor, [...history, page.nextCursor])
                : undefined
            }
          />
        ) : !failure && !pending ? (
          <Empty hint="Nothing is read until you write a reason and press Browse; each page is audited.">
            Choose a type, narrow it if you like, and browse newest first.
          </Empty>
        ) : null}
      </div>
    </div>
  );
}

function BrowseResults({
  page,
  filtered,
  pending,
  onFirst,
  onPrevious,
  onNext,
}: {
  page: ContentBrowsePage;
  filtered: boolean;
  pending: boolean;
  onFirst?: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
}) {
  const label = browseTypeLabel(page.targetType).toLowerCase();
  return (
    <div className="border-t border-border" aria-busy={pending}>
      {page.scanLimited ? (
        <p role="status" className="mx-16 mt-12 rounded-md bg-warning-subtle px-12 py-8 text-sm">
          Looked through {page.scanned} {label} without filling the page. There may be more matches
          further back: use “Continue scanning”.
        </p>
      ) : null}
      {page.items.length === 0 ? (
        <Empty
          hint={
            filtered
              ? 'Cases in specialist queues your roles do not admit, or in categories you have opted out of, do not count towards the open-case filter or the report count.'
              : undefined
          }
        >
          {page.scanLimited
            ? `No matching ${label} in this stretch.`
            : filtered
              ? `No ${label} match these filters.`
              : `No ${label} yet.`}
        </Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="nx-table">
            <caption className="sr-only">
              {browseTypeLabel(page.targetType)}, newest first. Metadata only.
            </caption>
            <thead>
              <tr>
                <th scope="col">Id</th>
                <th scope="col">
                  {page.targetType === 'PAGE' || page.targetType === 'COMMUNITY'
                    ? 'Owner'
                    : 'Author'}
                </th>
                <th scope="col">Created</th>
                <th scope="col">State</th>
                <th scope="col">Audience</th>
                <th scope="col">Details</th>
                <th scope="col">Labels</th>
                <th scope="col">Reports</th>
                <th scope="col">Case</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((row) => (
                <BrowseRow key={row.targetId} row={row} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {onFirst || onPrevious || onNext ? (
        <nav
          aria-label="Pagination"
          className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
        >
          {onFirst ? (
            <button type="button" className="nx-btn-ghost" onClick={onFirst} disabled={pending}>
              Back to the first page
            </button>
          ) : null}
          {onPrevious ? (
            <button type="button" className="nx-btn-ghost" onClick={onPrevious} disabled={pending}>
              Previous page
            </button>
          ) : null}
          {onNext ? (
            <button
              type="button"
              className="nx-btn-secondary ml-auto"
              onClick={onNext}
              disabled={pending}
            >
              {page.scanLimited ? 'Continue scanning' : 'Next page'}
            </button>
          ) : (
            <span className="ml-auto text-xs text-text-subtle">End of the list.</span>
          )}
        </nav>
      ) : null}
    </div>
  );
}

function details(row: ContentBrowseRow): string {
  const parts: string[] = [];
  if (row.kind) {
    parts.push(humanise(row.kind));
  }
  if (row.slug) {
    parts.push(`/${row.slug}`);
  }
  if (row.context) {
    parts.push(`in ${humanise(row.context.type).toLowerCase()} ${shortId(row.context.id)}`);
  }
  return parts.length ? parts.join(' · ') : '—';
}

function BrowseRow({ row }: { row: ContentBrowseRow }) {
  const link = 'nx-focusable rounded-sm text-accent-text underline';
  const typeName = humanise(row.targetType).toLowerCase();
  const caseable = row.openCase !== null || row.caseTarget.type !== 'SHORT_VIDEO';
  return (
    <tr>
      <td className="font-mono text-xs" title={row.targetId}>
        {shortId(row.targetId)}
      </td>
      <td className="text-xs">
        {row.ownerId ? (
          <Link
            href={`/users/${encodeURIComponent(row.ownerId)}`}
            prefetch={false}
            className={link}
            title={row.ownerId}
          >
            {row.ownerHandle ? `@${row.ownerHandle}` : shortId(row.ownerId)}
          </Link>
        ) : (
          '—'
        )}
      </td>
      <td className="text-xs">{timestamp(row.createdAt)}</td>
      <td className="text-xs">{humanise(row.state)}</td>
      <td className="text-xs">{humanise(row.audience ?? undefined)}</td>
      <td className="text-xs">{details(row)}</td>
      <td className="text-xs">
        {row.labels.length
          ? row.labels.map((labelType) => (
              <span key={labelType} className="nx-pill-warning mr-4">
                {humanise(labelType)}
              </span>
            ))
          : '—'}
      </td>
      <td className="nx-num text-xs">{row.reportCount}</td>
      <td className="text-xs">
        {row.openCase ? (
          <Link href={caseHref(row)} prefetch={false} className={link} title={row.openCase.caseId}>
            <span className={severityPill(row.openCase.severity)}>S{row.openCase.severity}</span>{' '}
            {humanise(row.openCase.status)}
            <span className="sr-only"> case {shortId(row.openCase.caseId)}</span>
          </Link>
        ) : caseable ? (
          <Link
            href={caseHref(row)}
            prefetch={false}
            className={link}
            aria-label={`Open a case on this ${typeName}${
              row.caseTarget.type !== row.targetType ? ' (on its companion post)' : ''
            }`}
          >
            Open a case
          </Link>
        ) : (
          '—'
        )}
      </td>
      <td className="text-xs">
        <Link
          href={lookupHref(row)}
          prefetch={false}
          className={link}
          aria-label={`Open ${typeName} ${shortId(row.targetId)} in the content lookup`}
        >
          Open
        </Link>
      </td>
    </tr>
  );
}
