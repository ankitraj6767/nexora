'use client';

import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import type { FormState } from './actions';
import { useT } from '@/i18n/client';

/**
 * The submit button, split out because `useFormStatus` only reports the status of the form it is
 * rendered inside — reading it in the parent that owns the `<form>` returns idle forever.
 *
 * Disabled while pending, which is the whole reason this exists: a double-submitted registration
 * consumes two signup rate-limit tokens and shows the user an error for a request that succeeded.
 */
function SubmitButton({
  label,
  pendingLabel,
  variant,
  blocked = false,
}: {
  label: string;
  pendingLabel: string;
  variant: 'primary' | 'secondary';
  blocked?: boolean;
}) {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      className={`${variant === 'primary' ? 'nx-btn-primary' : 'nx-btn-secondary'} w-full`}
      disabled={pending || blocked}
    >
      {/* aria-live so a screen reader announces the state change rather than silently swapping text. */}
      <span aria-live="polite">{pending ? pendingLabel : label}</span>
    </button>
  );
}

function SecondaryControls({ children }: { children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <fieldset disabled={pending} className="min-w-0">
      {children}
    </fieldset>
  );
}

interface AuthFormProps {
  action: (state: FormState, data: FormData) => Promise<FormState>;
  submitLabel: string;
  pendingLabel: string;
  children: React.ReactNode;
  /** Optional sibling controls that disappear when the credential form is retired. */
  afterSubmit?: React.ReactNode;
  /** Another deliberate action is already pending in a multi-step form. */
  interactionPending?: boolean;
  /** Secondary style for a form that is not the screen's main task, e.g. "send a new code". */
  variant?: 'primary' | 'secondary';
}

/**
 * Shared shell for the auth forms: server action wiring, error display, submit state.
 *
 * The error is rendered in a `role="alert"` region so it is announced. A failed sign-in that only
 * changes colour is invisible to a screen-reader user, who is left with a form that appears to have
 * done nothing.
 */
export function AuthForm({
  action,
  submitLabel,
  pendingLabel,
  children,
  afterSubmit,
  interactionPending = false,
  variant = 'primary',
}: AuthFormProps) {
  const [state, formAction] = useActionState(action, {});
  const t = useT();
  const recoveryReview = state.code === 'RECOVERY_REVIEW';
  const verificationReview =
    state.code === 'REGISTRATION_REVIEW' || state.code === 'VERIFICATION_REVIEW';
  const phoneReview = state.code === 'PHONE_REGISTRATION_REVIEW';
  const phoneSignInReview = state.code === 'PHONE_SIGNIN_REVIEW';
  const loginReview = state.code === 'LOGIN_REVIEW' || state.code === 'OAUTH_SIGNUP_REVIEW';
  const review =
    recoveryReview || verificationReview || phoneReview || phoneSignInReview || loginReview;
  const signInHref = phoneSignInReview && state.next === '/login/phone' ? state.next : undefined;
  const phoneHref = phoneReview && state.next === '/register/phone' ? state.next : undefined;
  const verifyHref =
    verificationReview && state.next?.startsWith('/verify?email=') ? state.next : undefined;

  return (
    <form
      action={formAction}
      className="space-y-16"
      noValidate
      onSubmit={interactionPending ? (event) => event.preventDefault() : undefined}
    >
      {state.error ? (
        <div
          role="alert"
          className="rounded-md border border-danger bg-danger-subtle px-12 py-8 text-sm text-text"
        >
          {state.error}
        </div>
      ) : null}

      {/* role="status" rather than "alert": a notice is news, not a problem, and should not interrupt. */}
      {state.notice ? (
        <div
          role="status"
          className="rounded-md border border-border bg-surface-sunken px-12 py-8 text-sm text-text"
        >
          {state.notice}
        </div>
      ) : null}

      {review ? (
        <div className="flex flex-col gap-8">
          <a href="/login" className="nx-btn-primary w-full">
            {t('auth.backToSignIn')}
          </a>
          {recoveryReview ? (
            <a href="/forgot-password" className="nx-btn-secondary w-full">
              {t('auth.resetPassword.requestNew')}
            </a>
          ) : verifyHref ? (
            <a href={verifyHref} className="nx-btn-secondary w-full">
              {t('auth.verify.title')}
            </a>
          ) : phoneHref ? (
            <a href={phoneHref} className="nx-btn-secondary w-full">
              {t('auth.phoneRegister.title')}
            </a>
          ) : signInHref ? (
            <a href={signInHref} className="nx-btn-secondary w-full">
              {t('auth.phoneSignIn')}
            </a>
          ) : null}
        </div>
      ) : (
        <>
          {children}
          <SubmitButton
            label={submitLabel}
            pendingLabel={pendingLabel}
            variant={variant}
            blocked={interactionPending}
          />
          {afterSubmit ? <SecondaryControls>{afterSubmit}</SecondaryControls> : null}
        </>
      )}
    </form>
  );
}
