'use client';

import { useId, useRef, useState } from 'react';
import type { ActionResult } from '@/lib/action-result';
import { APPROVAL_REASON_MIN, REASON_MAX } from '@/lib/limits';
import type { Role } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { useStepUp } from '../StepUp';
import { requestBan, requestRoleGrant, type ApprovalActionResult } from './actions';
import { isUuid } from '@/lib/validate';

const ROLES: { role: Role; label: string; note: string }[] = [
  { role: 'TRUST_SAFETY_ADMIN', label: 'Trust & Safety admin', note: 'Up to 365 days.' },
  { role: 'ADMIN', label: 'Admin', note: 'Up to 365 days.' },
  {
    role: 'SUPER_ADMIN',
    label: 'Super admin',
    note: 'Must expire, at most 7 days out.',
  },
];

function toInstant(local: string): string {
  if (!local) {
    return '';
  }
  const date = new Date(local);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/**
 * The two request forms: a gated role grant and a console ban.
 *
 * Both routes are step-up protected and audited. A request changes nothing by itself — the dialogue says
 * so — which is why it is a primary action rather than a danger one; the danger is on the approve side.
 */
export function RequestForms({
  targetUserId: initialTarget,
  actor,
}: {
  targetUserId?: string;
  actor: string;
}) {
  const id = useId();
  const { guard, prompt } = useStepUp();
  const [target, setTarget] = useState(initialTarget ?? '');
  const [role, setRole] = useState<Role>('TRUST_SAFETY_ADMIN');
  const [expires, setExpires] = useState('');
  const [justification, setJustification] = useState('');
  const [banReason, setBanReason] = useState('');
  const [grantResult, setGrantResult] = useState<ActionResult | null>(null);
  const [banResult, setBanResult] = useState<ActionResult | null>(null);
  const targetReady =
    isUuid(actor) && isUuid(target.trim()) && actor !== target.trim().toLowerCase();
  const [blocked, setBlocked] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const running = useRef(false);
  const run = async (action: () => Promise<ApprovalActionResult>): Promise<ActionResult> => {
    if (locked.current || running.current)
      return { error: 'Refresh the current requests before another action.' };
    running.current = true;
    setBusy(true);
    try {
      return await guard(async () => {
        let result: ApprovalActionResult;
        try {
          result = await action();
        } catch {
          result = {
            check: true,
            error:
              'The approval action could not be confirmed. Refresh before taking another action.',
          };
        }
        if (result.check || result.success) {
          locked.current = true;
          setBlocked(true);
        }
        return result;
      });
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-24 p-16 lg:grid-cols-2">
      {blocked ? (
        <button
          type="button"
          className="nx-btn-secondary lg:col-span-2"
          onClick={() => window.location.reload()}
        >
          Refresh current requests
        </button>
      ) : null}
      <div className="lg:col-span-2">
        <label htmlFor={`${id}-target`} className="nx-label">
          Account id
        </label>
        <input
          id={`${id}-target`}
          className="nx-input font-mono"
          value={target}
          disabled={busy || blocked}
          onChange={(event) => setTarget(event.target.value)}
          placeholder="00000000-0000-0000-0000-000000000000"
          aria-describedby={`${id}-target-hint`}
        />
        <p id={`${id}-target-hint`} className="mt-4 text-xs text-text-subtle">
          The account the request is about. Open it from Accounts to copy its id. Nobody can request
          anything for their own account.
        </p>
      </div>

      <section aria-labelledby={`${id}-grant-heading`} className="space-y-12">
        <h3 id={`${id}-grant-heading`} className="text-sm font-semibold text-text">
          Request a role grant
        </h3>
        <Feedback result={grantResult} />
        <div>
          <label htmlFor={`${id}-role`} className="nx-label">
            Role
          </label>
          <select
            id={`${id}-role`}
            className="nx-input"
            value={role}
            disabled={busy || blocked}
            onChange={(event) => setRole(event.target.value as Role)}
          >
            {ROLES.map((option) => (
              <option key={option.role} value={option.role}>
                {option.label} — {option.note}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-expires`} className="nx-label">
            Grant expires {role === 'SUPER_ADMIN' ? '(required)' : '(optional)'}
          </label>
          <input
            id={`${id}-expires`}
            type="datetime-local"
            className="nx-input"
            value={expires}
            disabled={busy || blocked}
            onChange={(event) => setExpires(event.target.value)}
            aria-invalid={Boolean(grantResult?.fieldErrors?.expiresAt)}
            aria-describedby={
              grantResult?.fieldErrors?.expiresAt ? `${id}-expires-error` : undefined
            }
          />
          {grantResult?.fieldErrors?.expiresAt ? (
            <p id={`${id}-expires-error`} className="mt-4 text-xs text-danger">
              {grantResult.fieldErrors.expiresAt}
            </p>
          ) : null}
        </div>
        <div>
          <label htmlFor={`${id}-justification`} className="nx-label">
            Justification (at least {APPROVAL_REASON_MIN} characters)
          </label>
          <textarea
            id={`${id}-justification`}
            className="nx-input"
            rows={2}
            maxLength={REASON_MAX}
            value={justification}
            disabled={busy || blocked}
            onChange={(event) => setJustification(event.target.value)}
          />
        </div>
        <ConfirmButton
          label="Request grant"
          tone="primary"
          title="Request this grant?"
          confirmLabel="Send request"
          pendingLabel="Requesting…"
          disabled={
            blocked ||
            busy ||
            !targetReady ||
            justification.trim().length < APPROVAL_REASON_MIN ||
            (role === 'SUPER_ADMIN' && !expires)
          }
          onConfirm={async () => {
            setGrantResult(null);
            const outcome = await run(() =>
              requestRoleGrant(
                actor,
                target.trim(),
                role,
                expires ? toInstant(expires) || 'invalid' : '',
                justification,
              ),
            );
            setGrantResult(outcome);
            if (outcome.success) {
              setJustification('');
            }
          }}
        >
          <p>
            Asks for <strong>{role}</strong> on <code>{target.trim()}</code>
            {expires ? ` until ${new Date(expires).toLocaleString()}` : ' with no expiry'}. Nothing
            changes until a second person approves it within 24 hours.
          </p>
          <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
            {justification.trim()}
          </p>
        </ConfirmButton>
      </section>

      <section aria-labelledby={`${id}-ban-heading`} className="space-y-12">
        <h3 id={`${id}-ban-heading`} className="text-sm font-semibold text-text">
          Request a ban
        </h3>
        <p className="text-xs text-text-muted">
          A console ban needs a second approver. A ban decided through moderation is confirmed from
          Escalations instead.
        </p>
        <Feedback result={banResult} />
        <div>
          <label htmlFor={`${id}-ban-reason`} className="nx-label">
            Reason (at least {APPROVAL_REASON_MIN} characters)
          </label>
          <textarea
            id={`${id}-ban-reason`}
            className="nx-input"
            rows={2}
            maxLength={REASON_MAX}
            value={banReason}
            disabled={busy || blocked}
            onChange={(event) => setBanReason(event.target.value)}
          />
        </div>
        <ConfirmButton
          label="Request ban"
          tone="primary"
          title="Request a ban?"
          confirmLabel="Send request"
          pendingLabel="Requesting…"
          disabled={
            blocked || busy || !targetReady || banReason.trim().length < APPROVAL_REASON_MIN
          }
          onConfirm={async () => {
            setBanResult(null);
            const outcome = await run(() => requestBan(actor, target.trim(), banReason));
            setBanResult(outcome);
            if (outcome.success) {
              setBanReason('');
            }
          }}
        >
          <p>
            Asks for <code>{target.trim()}</code> to be banned. The account keeps its access until a
            second person approves.
          </p>
          <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
            {banReason.trim()}
          </p>
        </ConfirmButton>
      </section>

      {prompt ? <div className="lg:col-span-2">{prompt}</div> : null}
    </div>
  );
}
