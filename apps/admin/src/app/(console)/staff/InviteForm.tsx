'use client';

import { useId, useState } from 'react';
import { humanise } from '@/lib/format';
import {
  GRANT_MAX_DAYS,
  INVITATION_EMAIL_MAX,
  INVITATION_TTL_DAYS,
  JUSTIFICATION_MIN,
  REASON_MAX,
} from '@/lib/limits';
import type { ActionResult } from '@/lib/action-result';
import type { Role, RoleDescription } from '@/lib/types';
import { ConfirmButton, Feedback } from '../Confirm';
import { useStepUp } from '../StepUp';
import { inviteStaff } from './actions';

/** `ApprovalService.APPROVAL_ROLES` below break-glass: accepting opens a two-person approval instead. */
const NEEDS_APPROVAL: readonly Role[] = ['TRUST_SAFETY_ADMIN', 'ADMIN'];

/**
 * Invite an email address to a staff role.
 *
 * <h2>The roles offered are the ones the server would accept from you</h2>
 * `invitable` is computed by the page from the permission matrix and the caller's own active grants: staff
 * roles below break-glass and below the caller's highest rank — the server's `requireInvitable` and grant
 * ceiling. That is a convenience, not the control; the server re-checks both, and again at acceptance, so
 * an inviter demoted in the meantime cannot have an old invitation honoured.
 *
 * <h2>Nothing about the invitee is kept here</h2>
 * The address is sent once. The confirmation restates it so a typo is caught before the mail goes, and the
 * field is cleared on success; the list below shows only the server's masked hint.
 */
export function InviteForm({ invitable }: { invitable: RoleDescription[] }) {
  const id = useId();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role | ''>('');
  const [expiresOn, setExpiresOn] = useState('');
  const [justification, setJustification] = useState('');
  const [result, setResult] = useState<ActionResult | null>(null);
  const { guard, prompt } = useStepUp();

  const chosen = invitable.find((description) => description.role === role);
  const emailError = result?.fieldErrors?.email;
  const expiryError = result?.fieldErrors?.expiresAt;

  // The date input's bounds, in the reviewer's calendar. The server re-checks the cap in UTC.
  const today = new Date();
  const minDate = new Date(today.getTime() + 86_400_000).toISOString().slice(0, 10);
  const maxDate = new Date(today.getTime() + (GRANT_MAX_DAYS - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const ready =
    email.trim().length > 0 && role !== '' && justification.trim().length >= JUSTIFICATION_MIN;

  return (
    <div className="space-y-12 p-16">
      <Feedback result={result} />

      <div>
        <label htmlFor={`${id}-email`} className="nx-label">
          Email address
        </label>
        <input
          id={`${id}-email`}
          type="email"
          className="nx-input"
          autoComplete="off"
          spellCheck={false}
          maxLength={INVITATION_EMAIL_MAX}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          aria-invalid={emailError ? true : undefined}
          aria-describedby={`${id}-email-hint${emailError ? ` ${id}-email-error` : ''}`}
        />
        <p id={`${id}-email-hint`} className="mt-4 text-xs text-text-subtle">
          The invitee accepts on their own account, whose verified primary email must be this
          address. It is not stored — only a masked hint is.
        </p>
        {emailError ? (
          <p id={`${id}-email-error`} className="mt-4 text-xs text-danger">
            {emailError}
          </p>
        ) : null}
      </div>

      <div>
        <label htmlFor={`${id}-role`} className="nx-label">
          Role
        </label>
        <select
          id={`${id}-role`}
          className="nx-input"
          value={role}
          onChange={(event) => {
            const next = invitable.find((description) => description.role === event.target.value);
            setRole(next ? next.role : '');
          }}
          aria-describedby={`${id}-role-hint`}
        >
          <option value="">Choose a role…</option>
          {invitable.map((description) => (
            <option key={description.role} value={description.role}>
              {humanise(description.role)} — rank {description.rank}
              {description.requiresWebauthn ? ', needs a passkey' : ', needs a second factor'}
              {NEEDS_APPROVAL.includes(description.role) ? ', approval on acceptance' : ''}
            </option>
          ))}
        </select>
        <p id={`${id}-role-hint`} className="mt-4 text-xs text-text-subtle">
          {chosen
            ? `${humanise(chosen.role)} confers ${chosen.permissions.length} permission(s). The invitee must sign in with ${
                chosen.requiresWebauthn ? 'a passkey' : 'an authenticator app or a passkey'
              } before they can accept.${
                NEEDS_APPROVAL.includes(chosen.role)
                  ? ' Accepting opens a two-person approval rather than granting.'
                  : ''
              }`
            : 'Staff roles below super admin and below your own.'}
        </p>
      </div>

      <div>
        <label htmlFor={`${id}-expiry`} className="nx-label">
          Role expires <span className="font-normal text-text-muted">(optional)</span>
        </label>
        <input
          id={`${id}-expiry`}
          type="date"
          className="nx-input"
          min={minDate}
          max={maxDate}
          value={expiresOn}
          onChange={(event) => setExpiresOn(event.target.value)}
          aria-invalid={expiryError ? true : undefined}
          aria-describedby={`${id}-expiry-hint${expiryError ? ` ${id}-expiry-error` : ''}`}
        />
        <p id={`${id}-expiry-hint`} className="mt-4 text-xs text-text-subtle">
          When the granted role lapses, at most {GRANT_MAX_DAYS} days out. Leave empty for no
          expiry. The invitation link itself always stops working after {INVITATION_TTL_DAYS} days.
        </p>
        {expiryError ? (
          <p id={`${id}-expiry-error`} className="mt-4 text-xs text-danger">
            {expiryError}
          </p>
        ) : null}
      </div>

      <div>
        <label htmlFor={`${id}-justification`} className="nx-label">
          Why (at least {JUSTIFICATION_MIN} characters)
        </label>
        <textarea
          id={`${id}-justification`}
          className="nx-input"
          rows={2}
          maxLength={REASON_MAX}
          value={justification}
          onChange={(event) => setJustification(event.target.value)}
        />
      </div>

      <ConfirmButton
        label="Send invitation"
        tone="primary"
        title={chosen ? `Invite someone as ${humanise(chosen.role)}?` : 'Send this invitation?'}
        confirmLabel="Send"
        pendingLabel="Sending…"
        disabled={!ready}
        onConfirm={async () => {
          if (role === '') {
            return;
          }
          setResult(null);
          const outcome = await guard(() => inviteStaff(email, role, expiresOn, justification));
          setResult(outcome);
          if (outcome.success) {
            setEmail('');
            setRole('');
            setExpiresOn('');
            setJustification('');
          }
        }}
      >
        <p>
          An enrolment link is mailed to <strong className="break-all">{email.trim()}</strong>. When
          its owner accepts, they receive {chosen ? humanise(chosen.role) : 'the role'}
          {expiresOn ? ` until the end of ${expiresOn} (UTC)` : ' with no expiry'}
          {chosen && NEEDS_APPROVAL.includes(chosen.role)
            ? ', once a second administrator approves'
            : ''}
          .
        </p>
        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
          {justification.trim()}
        </p>
      </ConfirmButton>
      {prompt}
    </div>
  );
}
