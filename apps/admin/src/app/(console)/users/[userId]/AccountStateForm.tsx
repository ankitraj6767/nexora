'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { humanise } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ActionResult } from '@/lib/action-result';
import type { AccountState } from '@/lib/types';
import { ConfirmButton, Feedback } from '../../Confirm';
import { useStepUp } from '../../StepUp';
import { changeAccountState, reloadAccountState } from './actions';
import { useAccountSessionRead } from './AccountSessionRead';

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
 * Which of {@link SETTABLE} the state machine allows from `current`.
 *
 * Mirrors `NexoraPrincipal.AccountState.canTransitionTo`: nothing leaves `DELETED`, and an unverified
 * account cannot be *deactivated* (there is nothing yet to hide). Offering a transition the server will
 * refuse with `409` is a control that exists only to fail, so those are omitted — and the server still
 * checks, because this list is a courtesy rather than the rule.
 */
function allowedFrom(current: AccountState) {
  if (current === 'DELETED') {
    return [];
  }
  return SETTABLE.filter(
    (option) =>
      option.state !== current &&
      !(current === 'PENDING_VERIFICATION' && option.state === 'DEACTIVATED'),
  );
}

/**
 * Account state control.
 *
 * <h2>Why it sits in a marked danger zone</h2>
 * It changes a real person's access and is visible to roles that mostly read. A bordered region with an
 * explicit heading is the difference between a reviewer knowing they are on a page that can ban somebody
 * and finding out by clicking.
 *
 * <h2>Confirmed, then possibly stepped up, and never retyped</h2>
 * The dialogue restates the move and the reason. If the server then wants a fresh factor, the step-up
 * prompt appears and the *same* request is replayed once the code is accepted — the reviewer does not
 * re-confirm or re-type the reason, which is where people start pasting "asdfasdfasdfasdfasdf".
 */
export function AccountStateForm({
  userId,
  handle,
  currentState,
}: {
  userId: string;
  handle: string;
  currentState: AccountState;
}) {
  const [chosen, setChosen] = useState<AccountState | ''>('');
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const { guard, prompt } = useStepUp();
  const router = useRouter();
  const sessionRead = useAccountSessionRead();
  const [reviewed, setReviewed] = useState<{ source: AccountState; state: AccountState } | null>(
    null,
  );
  const visibleState = reviewed?.source === currentState ? reviewed.state : currentState;
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<ActionResult | null>(null);
  const inFlight = useRef(false);
  const locked = useRef(false);
  const readCurrent = async () => {
    sessionRead?.publish({ userId, value: null });
    try {
      const response = await reloadAccountState(userId);
      if (response.currentAccountState?.userId !== userId) {
        setReview({ error: response.error ?? 'The current account state could not be read.' });
        return;
      }
      sessionRead?.publish({ userId, value: response.currentSessions ?? null });
      setReviewed({ source: currentState, state: response.currentAccountState.state });
      locked.current = false;
      setBlocked(false);
      setReview({
        success:
          'Current account state read. This read does not attribute an earlier uncertain action.',
      });
      router.refresh();
    } catch {
      setReview({ error: 'The current account state could not be read. Try the read again.' });
    }
  };
  const refresh = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setReview(null);
    try {
      await readCurrent();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const options = allowedFrom(visibleState);
  const reasonReady = reason.trim().length >= JUSTIFICATION_MIN;
  const target = SETTABLE.find((option) => option.state === chosen);

  return (
    <div className="nx-danger-zone space-y-24">
      <div>
        <h2 className="text-base font-semibold text-text">Account actions</h2>
        <p className="mt-2 text-sm text-text-muted">
          These change a real account. Every one is recorded against your handle and the account is
          told what happened. Needs <code>admin:user:state:write</code> and a fresh second factor.
        </p>
      </div>

      {options.length === 0 ? (
        <p className="text-sm text-text-muted">
          A deleted account cannot move to any other state — the data is gone, so reinstating it
          would produce an empty shell wearing somebody&rsquo;s handle.
        </p>
      ) : (
        <div className="space-y-12">
          <Feedback result={result} />
          {review ? <Feedback result={review} /> : null}
          {blocked ? (
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={busy}
              onClick={() => void refresh()}
            >
              Read current account
            </button>
          ) : null}
          <fieldset>
            <legend className="nx-label">
              Move @{handle} from {humanise(visibleState)} to
            </legend>
            <div className="space-y-8">
              {options.map((option) => (
                <label key={option.state} className="flex items-start gap-8 text-sm">
                  <input
                    type="radio"
                    name="state"
                    value={option.state}
                    className="nx-focusable mt-4"
                    checked={chosen === option.state}
                    onChange={() => setChosen(option.state)}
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
              Why (at least {JUSTIFICATION_MIN} characters)
            </label>
            <textarea
              id="state-reason"
              className="nx-input"
              rows={2}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              minLength={JUSTIFICATION_MIN}
              maxLength={REASON_MAX}
              aria-describedby="state-reason-hint"
            />
            <p id="state-reason-hint" className="mt-4 text-xs text-text-subtle">
              Recorded in the audit trail, and this is what the account&rsquo;s appeal is answered
              against.
            </p>
          </div>
          <ConfirmButton
            label={chosen === '' ? 'Choose a state' : `Apply ${humanise(chosen)}`}
            title={target ? `${target.label} @${handle}?` : 'Change account state?'}
            confirmLabel={target ? `${target.label} @${handle}` : 'Apply'}
            pendingLabel="Applying…"
            disabled={
              blocked ||
              busy ||
              chosen === '' ||
              !options.some((option) => option.state === chosen) ||
              !reasonReady
            }
            onConfirm={async () => {
              if (
                chosen === '' ||
                inFlight.current ||
                locked.current ||
                !options.some((option) => option.state === chosen)
              )
                return;
              const target = chosen,
                before = visibleState,
                note = reason;
              inFlight.current = true;
              setBusy(true);
              setReview(null);
              setResult(null);
              try {
                // The guard retries only a native STEP_UP_REQUIRED response after the same confirmed factor.
                const outcome = await guard(() => changeAccountState(userId, before, target, note));
                setResult(outcome);
                if (
                  outcome.actionUnconfirmed ||
                  ('accountStateUnconfirmed' in outcome && outcome.accountStateUnconfirmed === true)
                ) {
                  locked.current = true;
                  setBlocked(true);
                  sessionRead?.publish({ userId, value: null });
                }
                if (
                  outcome.success &&
                  outcome.confirmedAccountState?.userId === userId &&
                  outcome.confirmedAccountState.state === target
                ) {
                  setReviewed({ source: currentState, state: target });
                  setReason('');
                  setChosen('');
                  locked.current = true;
                  setBlocked(true);
                  await readCurrent();
                }
              } catch {
                locked.current = true;
                setBlocked(true);
                sessionRead?.publish({ userId, value: null });
                setResult({
                  error:
                    'The account state change could not be confirmed. Read the current account before another decision.',
                });
              } finally {
                inFlight.current = false;
                setBusy(false);
              }
            }}
          >
            <p>
              @{handle} moves from <strong>{humanise(visibleState)}</strong> to{' '}
              <strong>{chosen === '' ? '—' : humanise(chosen)}</strong>.
            </p>
            {target ? <p>{target.note}</p> : null}
            <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
              {reason.trim()}
            </p>
          </ConfirmButton>
          {prompt}
        </div>
      )}
    </div>
  );
}
