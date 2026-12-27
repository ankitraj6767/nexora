'use client';

import { useEffect, useRef, useState } from 'react';
import { humanise, timestamp } from '@/lib/format';
import { GRANT_MAX_DAYS, JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ActionResult } from '@/lib/action-result';
import type { Role, RoleDescription, RoleGrant } from '@/lib/types';
import type { Read } from '@/lib/read';
import {
  adoptRoleSnapshot,
  recordRoleChange,
  visibleRoleGrants,
  type RoleView,
} from '@/lib/role-receipt';
import { Empty, ErrorState } from '../../Panel';
import { ConfirmButton, Feedback } from '../../Confirm';
import { useStepUp } from '../../StepUp';
import { grantRole, revokeRole } from './actions';

/**
 * The account's role grants, with grant and revoke.
 *
 * <h2>What is offered, and what is left to the server</h2>
 * The role list comes from `GET /admin/permissions` and offers only roles the server marks `grantable` —
 * which excludes `SUPER_ADMIN` (break-glass, never a standing grant), `USER` and `SERVICE_ACCOUNT`. It
 * does *not* try to pre-filter by the grant ceiling: that depends on the caller's own highest role, which
 * the console does not hold locally, and a local guess would either hide a grant the reviewer can make or
 * offer one they cannot. So the ceiling and the self-grant refusal are the server's to enforce, and its
 * refusal is shown verbatim with the permission named.
 *
 * <h2>Role names are humanised in controls</h2>
 * The raw enum appears once per grant, in the list, so a reviewer can quote it. The select and the
 * dialogues use the readable form — and that also keeps the enum a unique string on the page, which the
 * Playwright suite relies on.
 */
export function RolesPanel({
  userId,
  handle,
  grants,
  matrix,
}: {
  userId: string;
  handle: string;
  grants: RoleGrant[];
  /** Only an exact native receipt supplies role suggestions; denial and unavailable are distinct. */
  matrix: Read<RoleDescription[]>;
}) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [role, setRole] = useState<Role | ''>('');
  const [expiresOn, setExpiresOn] = useState('');
  const [justification, setJustification] = useState('');
  const [revokeReason, setRevokeReason] = useState<Record<string, string>>({});
  const { guard, prompt } = useStepUp();
  const [roleView, setRoleView] = useState<RoleView>({ userId, changes: {} });
  const [writing, setWriting] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const inFlight = useRef(false);
  const reloadRequired = useRef(false);
  const writeLocked = writing || unconfirmed;

  useEffect(() => {
    setRoleView((view) => adoptRoleSnapshot(view, userId, grants));
  }, [userId, grants, roleView]);

  const shownGrants = visibleRoleGrants(grants, userId, roleView);
  async function commit(
    wantedRole: Role,
    action: () => Promise<ActionResult>,
    visibleGrantId?: string,
  ): Promise<boolean> {
    if (inFlight.current || reloadRequired.current) return false;
    inFlight.current = true;
    setWriting(true);
    setResult(null);
    const uncertain = () => {
      reloadRequired.current = true;
      setUnconfirmed(true);
      setResult({
        error:
          'The role change could not be confirmed. Reload this account before taking another role action.',
      });
      return false;
    };
    try {
      const outcome = await action();
      if (outcome.roleChangeUnconfirmed) return uncertain();
      if (!outcome.success) {
        setResult(outcome);
        return false;
      }
      const change = outcome.confirmedRoleChange;
      if (!change) return uncertain();
      if (
        change.userId !== userId ||
        change.role !== wantedRole ||
        (change.grant
          ? change.grant.role !== wantedRole || visibleGrantId !== undefined
          : !visibleGrantId)
      ) {
        return uncertain();
      }
      setRoleView((view) =>
        recordRoleChange(view, userId, wantedRole, change, grants, visibleGrantId),
      );
      setResult(outcome);
      return true;
    } catch {
      // The browser action can lose its reply after the write. Do not replay.
      return uncertain();
    } finally {
      inFlight.current = false;
      setWriting(false);
    }
  }

  const grantable = (matrix.status === 'ok' ? matrix.data : [])
    .filter((description) => description.grantable === true)
    .sort((a, b) => a.rank - b.rank);
  const chosen = grantable.find((description) => description.role === role);
  const activeRoles = new Set(
    shownGrants.filter((grant) => grant.active).map((grant) => grant.role),
  );

  // The date input's bounds, in the reviewer's calendar. The server re-checks the cap in UTC.
  const today = new Date();
  const minDate = new Date(today.getTime() + 86_400_000).toISOString().slice(0, 10);
  const maxDate = new Date(today.getTime() + (GRANT_MAX_DAYS - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);

  return (
    <div>
      {result ? (
        <div className="px-16 pt-12">
          <Feedback result={result} />
          {unconfirmed ? (
            <button
              type="button"
              className="nx-btn-secondary mt-8"
              onClick={() => window.location.reload()}
            >
              Reload account
            </button>
          ) : null}
        </div>
      ) : null}

      {shownGrants.length === 0 ? (
        <Empty>No roles.</Empty>
      ) : (
        <ul className="divide-y divide-border">
          {shownGrants.map((grant) => {
            const reason = revokeReason[grant.grantId] ?? '';
            return (
              <li key={grant.grantId} className="px-16 py-12 text-sm">
                <div className="flex flex-wrap items-center gap-8">
                  <span className="font-medium text-text">{grant.role}</span>
                  {grant.active ? (
                    <span className="nx-pill-success">active</span>
                  ) : (
                    <span className="nx-pill-neutral">lapsed</span>
                  )}
                  {grant.active && !grant.expiresAt && grant.role !== 'USER' ? (
                    <span className="nx-pill-warning">no expiry</span>
                  ) : null}
                </div>
                <p className="mt-2 text-xs text-text-muted">
                  granted {timestamp(grant.grantedAt)}
                  {grant.expiresAt ? ` · expires ${timestamp(grant.expiresAt)}` : ' · no expiry'}
                </p>
                {grant.justification ? (
                  <p className="mt-4 text-xs text-text-muted">{grant.justification}</p>
                ) : null}
                {/* USER is implicit and cannot be revoked; a lapsed grant has nothing left to revoke. */}
                {grant.active && grant.role !== 'USER' ? (
                  <details className="mt-8">
                    <summary className="nx-focusable cursor-pointer rounded-sm text-xs font-medium text-accent-text">
                      Revoke…
                    </summary>
                    <div className="mt-8 space-y-8">
                      <label htmlFor={`revoke-${grant.grantId}`} className="nx-label">
                        Why (at least {JUSTIFICATION_MIN} characters)
                      </label>
                      <textarea
                        id={`revoke-${grant.grantId}`}
                        className="nx-input"
                        rows={2}
                        maxLength={REASON_MAX}
                        value={reason}
                        onChange={(event) =>
                          setRevokeReason((current) => ({
                            ...current,
                            [grant.grantId]: event.target.value,
                          }))
                        }
                      />
                      <ConfirmButton
                        label="Revoke role"
                        title={`Revoke ${humanise(grant.role)} from @${handle}?`}
                        confirmLabel="Revoke"
                        pendingLabel="Revoking…"
                        disabled={writeLocked || reason.trim().length < JUSTIFICATION_MIN}
                        onConfirm={async () => {
                          await commit(
                            grant.role,
                            () => revokeRole(userId, grant.role, reason),
                            grant.grantId,
                          );
                        }}
                      >
                        <p>
                          @{handle} loses every permission {humanise(grant.role)} confers, from
                          their next request. Other roles they hold are unaffected.
                        </p>
                        <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
                          {reason.trim()}
                        </p>
                      </ConfirmButton>
                    </div>
                  </details>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <div className="space-y-12 border-t border-border px-16 py-12">
        <h3 className="text-sm font-semibold text-text">Grant a role</h3>
        {matrix.status === 'forbidden' ? (
          <p className="text-xs text-text-muted">
            The grantable roles come from the permission matrix, which needs{' '}
            <code>admin:permission:read</code>.
          </p>
        ) : matrix.status !== 'ok' ? (
          <ErrorState
            message={
              matrix.status === 'error'
                ? matrix.message
                : 'The permission matrix is unavailable. Reload before granting roles.'
            }
            requestId={matrix.status === 'error' ? matrix.requestId : undefined}
          />
        ) : (
          <>
            <p className="text-xs text-text-muted">
              Needs <code>admin:role:grant</code> and a fresh second factor. You can only grant
              roles below your own, never to yourself. Super admin is break-glass and is never
              granted here.
            </p>
            <div>
              <label htmlFor="grant-role" className="nx-label">
                Role
              </label>
              <select
                id="grant-role"
                className="nx-input"
                value={role}
                onChange={(event) => setRole(event.target.value as Role | '')}
              >
                <option value="">Choose a role…</option>
                {grantable.map((description) => (
                  <option
                    key={description.role}
                    value={description.role}
                    disabled={activeRoles.has(description.role)}
                  >
                    {humanise(description.role)} — rank {description.rank}
                    {description.requiresWebauthn
                      ? ', needs a passkey'
                      : description.requiresMfa
                        ? ', needs a second factor'
                        : ''}
                    {activeRoles.has(description.role) ? ' (held)' : ''}
                  </option>
                ))}
              </select>
              {chosen ? (
                <p className="mt-4 text-xs text-text-subtle">
                  Confers {chosen.permissions.length} permission(s).
                  {chosen.requiresWebauthn
                    ? ' The account will need a passkey to use the console with it — an authenticator code will not be accepted.'
                    : ''}
                </p>
              ) : null}
            </div>
            <div>
              <label htmlFor="grant-expiry" className="nx-label">
                Expires <span className="font-normal text-text-muted">(optional)</span>
              </label>
              <input
                id="grant-expiry"
                type="date"
                className="nx-input"
                min={minDate}
                max={maxDate}
                value={expiresOn}
                onChange={(event) => setExpiresOn(event.target.value)}
                aria-describedby="grant-expiry-hint"
              />
              <p id="grant-expiry-hint" className="mt-4 text-xs text-text-subtle">
                At most {GRANT_MAX_DAYS} days. Leave empty for no expiry — permitted, and exactly
                what an access review looks for.
              </p>
            </div>
            <div>
              <label htmlFor="grant-justification" className="nx-label">
                Why (at least {JUSTIFICATION_MIN} characters)
              </label>
              <textarea
                id="grant-justification"
                className="nx-input"
                rows={2}
                maxLength={REASON_MAX}
                value={justification}
                onChange={(event) => setJustification(event.target.value)}
              />
            </div>
            <ConfirmButton
              label="Grant role"
              tone="primary"
              title={chosen ? `Grant ${humanise(chosen.role)} to @${handle}?` : 'Grant a role?'}
              confirmLabel="Grant"
              pendingLabel="Granting…"
              disabled={
                writeLocked ||
                !chosen ||
                role === '' ||
                activeRoles.has(role) ||
                justification.trim().length < JUSTIFICATION_MIN
              }
              onConfirm={async () => {
                if (!chosen || role === '' || activeRoles.has(role)) return;
                if (
                  await commit(role, () =>
                    guard(async () => {
                      try {
                        return await grantRole(userId, role, expiresOn, justification);
                      } catch {
                        // Settle the guard even if the action reply is lost after an accepted factor.
                        // A second submission must not replay that potentially committed grant.
                        return { roleChangeUnconfirmed: true };
                      }
                    }),
                  )
                ) {
                  setRole('');
                  setExpiresOn('');
                  setJustification('');
                }
              }}
            >
              <p>
                @{handle} gains every permission {chosen ? humanise(chosen.role) : 'the role'}{' '}
                confers
                {chosen ? ` (${chosen.permissions.length})` : ''}, from their next request,{' '}
                {expiresOn ? `until the end of ${expiresOn} (UTC)` : 'with no expiry'}.
              </p>
              <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
                {justification.trim()}
              </p>
            </ConfirmButton>
            {prompt}
          </>
        )}
      </div>
    </div>
  );
}
