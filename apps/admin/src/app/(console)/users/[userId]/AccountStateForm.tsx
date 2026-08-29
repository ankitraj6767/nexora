'use client';

import { useActionState, useState } from 'react';
import { humanise } from '@/lib/format';
import type { AccountState } from '@/lib/types';
import { changeAccountState, endAllSessions, type AccountActionState } from './actions';

/**
 * The states an administrator may set.
 *
 * A deliberate subset, matching `AdminUserService.ADMINISTRABLE_STATES`. `DELETED` and
 * `DELETION_PENDING` are absent because deletion is a nine-step saga that erases data across every
 * module: setting the state directly would mark an account deleted while all of its content remained,
 * which is the worst of both outcomes. `PENDING_VERIFICATION` is unreachable by construction.
 */
const SETTABLE: { state: AccountState; label: string; note: string }[] = [
  { state: 'ACTIVE', label: 'Reinstate', note: 'Restores full access. Reversible.' },
  {
    state: 'SUSPENDED',
    label: 'Suspend',
    note: 'Can still sign in, read, appeal and export — so the appeal right stays usable. Cannot write.',
  },
  {
    state: 'DEACTIVATED',
    label: 'Deactivate',
    note: 'Hides the account. Reversible by the owner signing in.',
  },
  {
    state: 'BANNED',
    label: 'Ban',
    note: 'Cannot authenticate at all. Reversible, because a ban that cannot be reversed makes appeals decorative.',
  },
];

/**
 * Account state and session controls.
 *
 * <h2>Why these two sit together in a marked danger zone</h2>
 * They are the only controls on this screen that change anything, and both are visible to a role that
 * mostly reads. Putting them in a bordered region with an explicit heading is the difference between a
 * reviewer knowing they are on a page that can ban somebody and finding out by clicking.
 *
 * <h2>Both require a written reason, enforced before the request</h2>
 * The server requires a justification header of at least twenty characters and refuses without it. The
 * same length is checked here so the reviewer is told which field is short, rather than receiving a
 * `400 JUSTIFICATION_REQUIRED` that names no field.
 */
export function AccountStateForm({
  userId,
  handle,
  currentState,
  liveSessions,
}: {
  userId: string;
  handle: string;
  currentState: AccountState;
  liveSessions: number;
}) {
  const [stateResult, stateAction, statePending] = useActionState<AccountActionState, FormData>(
    changeAccountState,
    {},
  );
  const [sessionResult, sessionAction, sessionPending] = useActionState<
    AccountActionState,
    FormData
  >(endAllSessions, {});

  const [chosen, setChosen] = useState<AccountState | ''>('');

  return (
    <div className="nx-danger-zone space-y-24">
      <div>
        <h2 className="text-base font-semibold text-text">Account actions</h2>
        <p className="mt-2 text-sm text-text-muted">
          These change a real account. Every one is recorded against your handle and the account is
          told what happened.
        </p>
      </div>

      {/* ---- state ---------------------------------------------------------- */}
      <form action={stateAction} className="space-y-12" noValidate>
        <input type="hidden" name="userId" value={userId} />

        <Feedback result={stateResult} />

        <fieldset>
          <legend className="nx-label">
            Move @{handle} from {humanise(currentState)} to
          </legend>
          <div className="space-y-8">
            {SETTABLE.filter((option) => option.state !== currentState).map((option) => (
              <label key={option.state} className="flex items-start gap-8 text-sm">
                <input
                  type="radio"
                  name="state"
                  value={option.state}
                  className="nx-focusable mt-4"
                  checked={chosen === option.state}
                  onChange={() => setChosen(option.state)}
                  required
                />
                <span>
                  <span className="font-medium text-text">{option.label}</span>
                  <span className="block text-xs text-text-muted">{option.note}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor="state-reason" className="nx-label">
            Why (at least 20 characters)
          </label>
          <textarea
            id="state-reason"
            name="reason"
            className="nx-input"
            rows={2}
            minLength={20}
            maxLength={500}
            required
          />
          <p className="mt-4 text-xs text-text-subtle">
            Recorded in the audit trail, and this is what the account&rsquo;s appeal is answered
            against.
          </p>
        </div>

        <button type="submit" className="nx-btn-danger" disabled={statePending || chosen === ''}>
          {statePending
            ? 'Applying…'
            : chosen === ''
              ? 'Choose a state'
              : `Apply ${humanise(chosen)}`}
        </button>
      </form>

      <hr className="border-danger/30" />

      {/* ---- sessions ------------------------------------------------------- */}
      <form action={sessionAction} className="space-y-12" noValidate>
        <input type="hidden" name="userId" value={userId} />

        <Feedback result={sessionResult} />

        <div>
          <h3 className="text-sm font-semibold text-text">End every session</h3>
          <p className="mt-2 text-xs text-text-muted">
            {liveSessions === 0
              ? 'No live sessions right now.'
              : `${liveSessions} live session(s). Use this when the account may be compromised — it ends all of them, including the owner's.`}
          </p>
        </div>

        <div>
          <label htmlFor="session-reason" className="nx-label">
            Why (at least 20 characters)
          </label>
          <textarea
            id="session-reason"
            name="reason"
            className="nx-input"
            rows={2}
            minLength={20}
            maxLength={500}
            required
          />
        </div>

        <button type="submit" className="nx-btn-secondary" disabled={sessionPending}>
          {sessionPending ? 'Ending…' : 'End all sessions'}
        </button>
      </form>
    </div>
  );
}

/**
 * Result feedback for either form.
 *
 * `role="alert"` on failure and `role="status"` on success: an alert interrupts, which is right for
 * something that did not happen, and a status does not, which is right for something that did.
 */
function Feedback({ result }: { result: AccountActionState }) {
  if (result.success) {
    return (
      <p role="status" className="rounded-md bg-success-subtle px-12 py-8 text-sm text-success">
        {result.success}
      </p>
    );
  }
  if (result.error) {
    return (
      <p role="alert" className="rounded-md bg-surface px-12 py-8 text-sm text-danger">
        {result.error}
      </p>
    );
  }
  return null;
}
