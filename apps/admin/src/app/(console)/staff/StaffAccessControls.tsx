'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ActionResult } from '@/lib/action-result';
import { humanise, shortId } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { Role, StaffDisabled, StaffEnabled } from '@/lib/types';
import { NoteAction } from '../NoteAction';
import { disableStaff, enableStaff, reloadStaffRoles } from './actions';
import { Feedback } from '../Confirm';

type Outcome =
  | { kind: 'disabled'; result: StaffDisabled }
  | { kind: 'enabled'; result: StaffEnabled };

/**
 * Disable or re-enable one staff account, and what the server says happened.
 *
 * <h2>Which control is offered</h2>
 * There is no read that says whether an account has an open disablement, so the choice follows the grants
 * the page already shows: an account holding an active staff role is offered Disable; one holding none is
 * offered Re-enable, which the server answers with `404` when there is nothing to lift. Neither is decided
 * by the caller's role — `admin:staff:disable`, the grant ceiling and the self-disable refusal are the
 * server's, and its refusal is shown with the permission named. Only the caller's *own* account is withheld,
 * because that is identity rather than role.
 *
 * <h2>The result is kept here, not in the action's feedback line</h2>
 * An independent current-grants read refreshes the page and flips which control renders — so the
 * structured answer (roles removed and sessions ended; restored, waiting for approval, not restored) lives
 * in this component and survives the swap.
 */
export function StaffAccessControls({
  userId,
  handle,
  activeStaffRoles,
  self,
}: {
  userId: string;
  handle: string;
  /** The account's active, unexpired staff grants. */
  activeStaffRoles: Role[];
  /** The signed-in reviewer's own account. */
  self: boolean;
}) {
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [reviewed, setReviewed] = useState<{ source: Role[]; roles: Role[] } | null>(null);
  const currentRoles = reviewed?.source === activeStaffRoles ? reviewed.roles : activeStaffRoles;
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<ActionResult | null>(null);
  const inFlight = useRef(false);
  const locked = useRef(false);
  const router = useRouter();
  const readCurrent = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setReview(null);
    try {
      const fresh = await reloadStaffRoles(userId);
      if (!fresh.roles) {
        setReview({ error: fresh.error ?? 'Current grants could not be read.' });
        return;
      }
      setReviewed({ source: activeStaffRoles, roles: fresh.roles });
      setReview({
        success:
          'Current staff grants read. This read does not attribute an earlier uncertain action.',
      });
      locked.current = false;
      setBlocked(false);
      router.refresh();
    } catch {
      setReview({ error: 'Current grants could not be read. Try the read again.' });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const observe = (result: ActionResult) => {
    if (result.actionUnconfirmed || result.success) {
      locked.current = true;
      setBlocked(true);
    }
    if (result.success) void readCurrent();
  };
  const run = async (kind: 'disabled' | 'enabled', note: string): Promise<ActionResult> => {
    if (inFlight.current || locked.current)
      return { error: 'Read current grants before another decision.' };
    inFlight.current = true;
    setBusy(true);
    setReview(null);
    try {
      const result =
        kind === 'disabled'
          ? await disableStaff(userId, currentRoles, note)
          : await enableStaff(userId, currentRoles, note);
      if (result.disabled) setOutcome({ kind: 'disabled', result: result.disabled });
      if (result.enabled) setOutcome({ kind: 'enabled', result: result.enabled });
      if (result.actionUnconfirmed || result.success) {
        locked.current = true;
        setBlocked(true);
      }
      return result;
    } catch {
      locked.current = true;
      setBlocked(true);
      return {
        actionUnconfirmed: true,
        error:
          'The staff access change could not be confirmed. Read the current grants before another decision.',
      };
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  if (self) {
    return (
      <p className="text-xs text-text-muted">
        You can&rsquo;t disable or re-enable your own staff access. A colleague has to, so an
        account under suspicion cannot quietly remove its own grants.
      </p>
    );
  }

  return (
    <div className="space-y-12">
      {outcome ? <OutcomeSummary outcome={outcome} userId={userId} handle={handle} /> : null}
      {review ? <Feedback result={review} /> : null}
      {blocked ? (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={busy}
          onClick={() => void readCurrent()}
        >
          Read current grants
        </button>
      ) : null}

      {currentRoles.length > 0 ? (
        <NoteAction
          label="Disable staff access"
          title={`Disable staff access for @${handle}?`}
          confirmLabel="Disable"
          tone="danger"
          stepUp
          noteLabel="Why"
          hint={`Needs admin:staff:disable, a role above theirs and a fresh second factor. Between ${JUSTIFICATION_MIN} and ${REASON_MAX} characters; recorded in the audit trail.`}
          minLength={JUSTIFICATION_MIN}
          maxLength={REASON_MAX}
          pendingLabel="Disabling…"
          consequence={
            <>
              <p>
                @{handle} loses every staff role they hold (
                {currentRoles.map((role) => humanise(role)).join(', ')}) and every session ends now.
                The account itself stays usable as a person, with no staff capability.
              </p>
              <p>
                Re-enabling restores what was removed where a fresh grant would be allowed; super
                admin is never restored.
              </p>
            </>
          }
          disabled={blocked || busy}
          run={(note) => run('disabled', note)}
          onSettled={observe}
        />
      ) : (
        <NoteAction
          label="Re-enable staff access"
          title={`Re-enable staff access for @${handle}?`}
          confirmLabel="Re-enable"
          tone="primary"
          stepUp
          noteLabel="Why"
          hint={`Lifts an open staff disablement. Needs admin:staff:disable and a fresh second factor. Between ${JUSTIFICATION_MIN} and ${REASON_MAX} characters.`}
          minLength={JUSTIFICATION_MIN}
          maxLength={REASON_MAX}
          pendingLabel="Re-enabling…"
          consequence={
            <p>
              The roles removed when @{handle} was disabled are restored directly where you could
              grant them yourself, through a two-person approval for trust &amp; safety admin and
              admin, and not at all if they lapsed meanwhile, are above your own role, or are super
              admin. The result lists each.
            </p>
          }
          disabled={blocked || busy}
          run={(note) => run('enabled', note)}
          onSettled={observe}
        />
      )}
    </div>
  );
}

function OutcomeSummary({
  outcome,
  userId,
  handle,
}: {
  outcome: Outcome;
  userId: string;
  handle: string;
}) {
  if (outcome.kind === 'disabled') {
    const { rolesRemoved, sessionsRevoked } = outcome.result;
    return (
      <div role="status" className="rounded-md border border-border bg-surface-sunken p-12 text-sm">
        <p className="font-medium text-text">Staff access disabled for @{handle}.</p>
        <dl className="mt-8 space-y-4 text-xs text-text-muted">
          <div>
            <dt className="inline font-medium">Roles removed: </dt>
            <dd className="inline">
              {rolesRemoved.length === 0
                ? 'none'
                : rolesRemoved.map((role) => humanise(role)).join(', ')}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium">Sessions ended: </dt>
            <dd className="inline">{sessionsRevoked}</dd>
          </div>
        </dl>
      </div>
    );
  }
  const { restored, pendingApprovals, skipped } = outcome.result;
  return (
    <div role="status" className="rounded-md border border-border bg-surface-sunken p-12 text-sm">
      <p className="font-medium text-text">Staff access re-enabled for @{handle}.</p>
      <dl className="mt-8 space-y-4 text-xs text-text-muted">
        <div>
          <dt className="inline font-medium">Restored: </dt>
          <dd className="inline">
            {restored.length === 0 ? 'none' : restored.map((role) => humanise(role)).join(', ')}
          </dd>
        </div>
        <div>
          <dt className="inline font-medium">Waiting for a second approver: </dt>
          <dd className="inline">
            {pendingApprovals.length === 0 ? (
              'none'
            ) : (
              <>
                {pendingApprovals.map((id) => (
                  <span key={id} title={id} className="mr-8">
                    {shortId(id)}
                  </span>
                ))}
                <Link
                  href={`/approvals?status=PENDING&targetUserId=${encodeURIComponent(userId)}`}
                  className="nx-focusable rounded-sm text-accent-text underline"
                >
                  Open approvals
                </Link>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt className="font-medium">Not restored:</dt>
          <dd>
            {skipped.length === 0 ? (
              'none'
            ) : (
              <ul className="mt-2 list-disc pl-16">
                {skipped.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}
