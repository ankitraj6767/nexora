import { compactCount } from '@/lib/format';
import type { PageState } from '@/lib/types';

/**
 * Presentational building blocks shared across studio screens.
 *
 * Pure server components with no state and no API access. Kept in one place so a stat tile, an empty
 * state and a state pill look identical everywhere — the same reason the design tokens are shared.
 */

/** A page-level heading with an optional right-hand action slot. */
export function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-24 flex flex-wrap items-start justify-between gap-16">
      <div>
        <h1 className="text-2xl">{title}</h1>
        {description ? <p className="mt-4 text-sm text-text-muted">{description}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

/** A single metric tile: a large number and a label, never a number without a label. */
export function StatTile({
  value,
  label,
  hint,
}: {
  value: number | string | null | undefined;
  label: string;
  hint?: string;
}) {
  const display = typeof value === 'number' ? compactCount(value) : (value ?? '—');
  return (
    <div className="nx-stat">
      <div className="nx-stat-value">{display}</div>
      <div className="nx-stat-label">{label}</div>
      {hint ? <div className="mt-2 text-xs text-text-subtle">{hint}</div> : null}
    </div>
  );
}

/** The empty state pattern: a title, a sentence, and an optional call to action. */
export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="nx-card flex flex-col items-center gap-12 p-32 text-center">
      <h2 className="text-lg">{title}</h2>
      <p className="max-w-prose text-sm text-text-muted">{body}</p>
      {action ? <div>{action}</div> : null}
    </div>
  );
}

/**
 * A permission notice, shown when a panel returns 403.
 *
 * Distinct from an empty state on purpose: "you cannot see this" and "there is nothing here" are
 * different facts, and rendering the first as the second hides a role problem the creator can fix.
 */
export function AccessNotice({ what }: { what: string }) {
  return (
    <div className="nx-card p-24">
      <h2 className="text-lg">Not available to this account</h2>
      <p className="mt-4 text-sm text-text-muted">
        Your account does not currently have access to {what}. This usually means it needs a creator or
        business role, which is granted from the main app.
      </p>
    </div>
  );
}

/** An inline error note for a failed but non-fatal load. */
export function ErrorNote({ message }: { message: string }) {
  return (
    <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
      {message}
    </p>
  );
}

/** A page's publication state as an accessible, labelled pill. */
export function PageStatePill({ state }: { state: PageState }) {
  switch (state) {
    case 'PUBLISHED':
      return <span className="nx-pill-success">Published</span>;
    case 'UNPUBLISHED':
      return <span className="nx-pill-warning">Unpublished</span>;
    case 'DRAFT':
    default:
      return <span className="nx-pill-neutral">Draft</span>;
  }
}

/** A verified badge, rendered from the real flag rather than inferred from a name. */
export function VerifiedBadge() {
  return <span className="nx-pill-accent">Verified</span>;
}
