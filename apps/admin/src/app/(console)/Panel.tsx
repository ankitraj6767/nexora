import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The console's state primitives.
 *
 * Every screen here loads several independently-permissioned things, so "the whole page failed" is
 * almost never the right rendering. Brief §44 requires loading, empty, error and disabled states on
 * every major screen; these are those states, defined once so eight screens cannot disagree about what
 * an empty table looks like.
 */

export function Panel({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="nx-card mb-24 overflow-hidden">
      <header className="flex flex-wrap items-start gap-12 border-b border-border px-16 py-12">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-text">{title}</h2>
          {description ? <p className="mt-2 text-sm text-text-muted">{description}</p> : null}
        </div>
        {action ? <div className="ml-auto">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

/**
 * What a panel renders when the API answered `403`.
 *
 * Names the permission. A console that says only "access denied" leaves a reviewer unable to ask for
 * the right thing — and the permission strings are not secret; they are published by
 * `GET /api/v1/admin/permissions` to every staff role precisely so a grant's consequences are legible.
 */
export function NoAccess({ permission }: { permission: string }) {
  return (
    <div className="px-16 py-24 text-sm text-text-muted">
      <p className="font-medium text-text">You don&rsquo;t have access to this section.</p>
      <p className="mt-4">
        It needs <code className="rounded-sm bg-surface-sunken px-4 py-2">{permission}</code>, which
        your roles don&rsquo;t include.
      </p>
    </div>
  );
}

/**
 * An empty state.
 *
 * `hint` matters more here than on a product surface: an empty moderation queue and a queue you cannot
 * see are the same picture, and the difference is the thing a reviewer needs to know.
 */
export function Empty({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="px-16 py-24 text-sm text-text-muted">
      <p>{children}</p>
      {hint ? <p className="mt-4 text-xs text-text-subtle">{hint}</p> : null}
    </div>
  );
}

/** An error state that keeps the request id, because that is what makes a report actionable. */
export function ErrorState({ message, requestId }: { message: string; requestId?: string }) {
  return (
    <div role="alert" className="px-16 py-24 text-sm">
      <p className="font-medium text-danger">{message}</p>
      {requestId ? (
        <p className="mt-4 text-xs text-text-subtle">
          Request <code className="rounded-sm bg-surface-sunken px-4 py-2">{requestId}</code> —
          quote this if you report it.
        </p>
      ) : null}
    </div>
  );
}

/**
 * A skeleton table, for `loading.tsx`.
 *
 * Rows sized to the real table so the layout does not jump when content arrives. A spinner would be
 * less work and would also hide how much is coming.
 */
export function TableSkeleton({ rows = 5, columns = 4 }: { rows?: number; columns?: number }) {
  return (
    <div className="p-16" aria-hidden="true">
      <div className="space-y-8">
        {Array.from({ length: rows }).map((_, rowIndex) => (
          <div key={rowIndex} className="flex gap-12">
            {Array.from({ length: columns }).map((__, columnIndex) => (
              <div key={columnIndex} className="nx-skeleton h-16 flex-1" />
            ))}
          </div>
        ))}
      </div>
      {/* The visual skeleton is aria-hidden, so the state is announced once here instead of as a
          screenful of meaningless boxes. */}
      <span className="sr-only" aria-live="polite">
        Loading
      </span>
    </div>
  );
}

/** A labelled figure. Used across the overview; the label is never dropped to save space. */
export function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="nx-card p-16">
      <p className="text-xs font-medium uppercase tracking-wide text-text-muted">{label}</p>
      <p className="nx-num mt-4 text-2xl font-semibold text-text">{value}</p>
      {hint ? <p className="mt-4 text-xs text-text-subtle">{hint}</p> : null}
    </div>
  );
}

/**
 * Cursor pagination for a server-rendered list.
 *
 * Forward-only, because the API's cursors are: a signed, opaque keyset position with no "previous". So
 * the pager offers "Next page" and "Back to the first page", which is everything the server can answer,
 * rather than numbered pages it cannot. The current filters are carried through in the query string so a
 * filtered list stays filtered as it pages.
 */
export function CursorPager({
  path,
  params,
  nextCursor,
  cursorParam = 'cursor',
}: {
  path: string;
  /** The filters to keep, without the cursor. Empty values are dropped. */
  params: Record<string, string | undefined>;
  nextCursor: string | null | undefined;
  cursorParam?: string;
}) {
  const onLaterPage = params[cursorParam] !== undefined && params[cursorParam] !== '';
  if (!nextCursor && !onLaterPage) {
    return null;
  }
  const query = (cursor: string | null) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key !== cursorParam && value) {
        search.set(key, value);
      }
    }
    if (cursor) {
      search.set(cursorParam, cursor);
    }
    const text = search.toString();
    return text ? `${path}?${text}` : path;
  };
  return (
    <nav
      aria-label="Pagination"
      className="flex flex-wrap items-center gap-8 border-t border-border px-16 py-12"
    >
      {onLaterPage ? (
        <Link href={query(null)} className="nx-btn-ghost">
          Back to the first page
        </Link>
      ) : null}
      {nextCursor ? (
        <Link href={query(nextCursor)} className="nx-btn-secondary ml-auto">
          Next page
        </Link>
      ) : (
        <span className="ml-auto text-xs text-text-subtle">End of the list.</span>
      )}
    </nav>
  );
}

/**
 * What a panel renders for a read that did not produce data: the named permission, a not-found, or the
 * error with its request id. Pairs with `read()` in `lib/read.ts`.
 */
export function ReadFailure({
  result,
  permission,
  notFound = 'Nothing exists with that id.',
}: {
  result:
    | { status: 'forbidden' }
    | { status: 'not-found' }
    | { status: 'error'; message: string; requestId?: string };
  permission: string;
  notFound?: string;
}) {
  switch (result.status) {
    case 'forbidden':
      return <NoAccess permission={permission} />;
    case 'not-found':
      return <Empty>{notFound}</Empty>;
    case 'error':
      return <ErrorState message={result.message} requestId={result.requestId} />;
  }
}
