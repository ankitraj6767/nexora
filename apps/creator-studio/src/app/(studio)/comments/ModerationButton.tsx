'use client';

import { useActionState, useState } from 'react';
import type { ModerationState } from './actions';

/**
 * One moderation control: a button that submits a server action with hidden fields, optionally behind a
 * two-step confirmation for the irreversible ones (delete, hide, restrict).
 *
 * The outcome is announced in a polite live region beside the button, so a screen-reader user hears "Approved"
 * without the focus moving. After success the button is replaced by that word rather than left clickable, because
 * the server component above it re-renders on revalidation and the row will usually leave the list.
 */
export function ModerationButton({
  action,
  fields,
  label,
  pendingLabel,
  confirm,
  variant = 'ghost',
}: {
  action: (previous: ModerationState, formData: FormData) => Promise<ModerationState>;
  fields: Record<string, string>;
  label: string;
  pendingLabel: string;
  /** When set, the first press reveals this question with Confirm and Cancel. */
  confirm?: string;
  variant?: 'ghost' | 'primary' | 'danger';
}) {
  const [state, formAction, pending] = useActionState<ModerationState, FormData>(action, {});
  const [confirming, setConfirming] = useState(false);
  const buttonClass =
    variant === 'primary'
      ? 'nx-btn-primary px-12 text-xs'
      : variant === 'danger'
        ? 'nx-btn-danger px-12 text-xs'
        : 'nx-btn-ghost px-8 text-xs';

  if (state.done) {
    return (
      <span className="text-xs text-text-subtle" role="status">
        {state.done}
      </span>
    );
  }

  const hidden = Object.entries(fields).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));

  if (confirm && !confirming) {
    return (
      <span className="flex items-center gap-8">
        {state.error ? (
          <span role="alert" className="text-xs text-danger">
            {state.error}
          </span>
        ) : null}
        <button type="button" className={buttonClass} onClick={() => setConfirming(true)}>
          {label}
        </button>
      </span>
    );
  }

  return (
    <form action={formAction} className="flex flex-wrap items-center gap-8">
      {hidden}
      {confirm ? <span className="text-xs text-text-muted">{confirm}</span> : null}
      {state.error ? (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      ) : null}
      <button
        type="submit"
        className={confirm && variant !== 'primary' ? 'nx-btn-danger px-12 text-xs' : buttonClass}
        disabled={pending}
      >
        {pending ? pendingLabel : confirm ? 'Confirm' : label}
      </button>
      {confirm ? (
        <button
          type="button"
          className="nx-btn-ghost px-8 text-xs"
          onClick={() => setConfirming(false)}
          disabled={pending}
        >
          Cancel
        </button>
      ) : null}
    </form>
  );
}
