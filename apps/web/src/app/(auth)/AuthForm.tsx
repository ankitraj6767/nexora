'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import type { FormState } from './actions';

/**
 * The submit button, split out because `useFormStatus` only reports the status of the form it is
 * rendered inside — reading it in the parent that owns the `<form>` returns idle forever.
 *
 * Disabled while pending, which is the whole reason this exists: a double-submitted registration
 * consumes two signup rate-limit tokens and shows the user an error for a request that succeeded.
 */
function SubmitButton({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const { pending } = useFormStatus();

  return (
    <button type="submit" className="nx-btn-primary w-full" disabled={pending}>
      {/* aria-live so a screen reader announces the state change rather than silently swapping text. */}
      <span aria-live="polite">{pending ? pendingLabel : label}</span>
    </button>
  );
}

interface AuthFormProps {
  action: (state: FormState, data: FormData) => Promise<FormState>;
  submitLabel: string;
  pendingLabel: string;
  children: React.ReactNode;
}

/**
 * Shared shell for the auth forms: server action wiring, error display, submit state.
 *
 * The error is rendered in a `role="alert"` region so it is announced. A failed sign-in that only
 * changes colour is invisible to a screen-reader user, who is left with a form that appears to have
 * done nothing.
 */
export function AuthForm({ action, submitLabel, pendingLabel, children }: AuthFormProps) {
  const [state, formAction] = useActionState(action, {});

  return (
    <form action={formAction} className="space-y-16" noValidate>
      {state.error ? (
        <div
          role="alert"
          className="rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm text-text"
        >
          {state.error}
        </div>
      ) : null}

      {children}

      <SubmitButton label={submitLabel} pendingLabel={pendingLabel} />
    </form>
  );
}
