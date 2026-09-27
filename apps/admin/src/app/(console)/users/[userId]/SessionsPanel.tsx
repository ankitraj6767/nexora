'use client';

import { useState } from 'react';
import { shortId, timestamp } from '@/lib/format';
import { JUSTIFICATION_MIN, REASON_MAX } from '@/lib/limits';
import type { ActionResult } from '@/lib/action-result';
import type { AdminSession } from '@/lib/types';
import { Empty } from '../../Panel';
import { ConfirmButton, Feedback } from '../../Confirm';
import { endAllSessions, endSession } from './actions';

/**
 * The account's live sessions, with revoke-one and revoke-all.
 *
 * <h2>Two revocations with different friction, matching the server</h2>
 * Ending one session needs no written reason — the server's route does not ask for one, and the case is
 * usually "that device is not theirs". Ending every session requires a justification, because it signs
 * the owner out everywhere and is the account-takeover response. Neither is step-up gated on the server,
 * deliberately: a factor prompt between "my account was stolen" and the remedy costs minutes at the only
 * moment they matter.
 *
 * Both need `security:session:revoke:any` (`SENIOR_MODERATOR`, `ADMIN`). A role without it sees the
 * controls and gets the server's refusal, naming the permission — a hidden control is one nobody can
 * learn they are missing.
 */
export function SessionsPanel({
  userId,
  handle,
  sessions,
}: {
  userId: string;
  handle: string;
  sessions: AdminSession[];
}) {
  const [result, setResult] = useState<ActionResult | null>(null);
  const [reason, setReason] = useState('');

  return (
    <div>
      {result ? (
        <div className="px-16 pt-12">
          <Feedback result={result} />
        </div>
      ) : null}
      {sessions.length === 0 ? (
        <Empty>No live sessions.</Empty>
      ) : (
        <table className="nx-table">
          <thead>
            <tr>
              <th scope="col">Session</th>
              <th scope="col">Platform</th>
              <th scope="col">Signed in with</th>
              <th scope="col">Location</th>
              <th scope="col">Last seen</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sessions.map((session) => (
              <tr key={session.sessionId}>
                <td title={session.sessionId} className="nx-num">
                  {shortId(session.sessionId)}
                </td>
                <td>
                  {session.platform ?? '—'}
                  {session.appVersion ? (
                    <span className="text-text-subtle"> {session.appVersion}</span>
                  ) : null}
                </td>
                <td>
                  {/*
                    The most useful single signal when judging whether a session is the attacker's: a
                    password-only session next to a passkey one is the anomaly.
                  */}
                  {session.authMethods.length === 0 ? (
                    '—'
                  ) : (
                    <span
                      className={
                        session.authMethods.includes('webauthn')
                          ? 'nx-pill-success'
                          : session.authMethods.includes('otp')
                            ? 'nx-pill-neutral'
                            : 'nx-pill-warning'
                      }
                    >
                      {session.authMethods.join(' + ')}
                    </span>
                  )}
                </td>
                <td>{session.approximateCity ?? '—'}</td>
                <td>{timestamp(session.lastSeenAt)}</td>
                <td className="text-right">
                  <ConfirmButton
                    label="End"
                    tone="secondary"
                    title="End this session?"
                    confirmLabel="End session"
                    pendingLabel="Ending…"
                    onConfirm={async () => {
                      setResult(null);
                      setResult(await endSession(userId, session.sessionId));
                    }}
                  >
                    <p>
                      Session <code title={session.sessionId}>{shortId(session.sessionId)}</code> on{' '}
                      {session.platform ?? 'an unknown platform'}
                      {session.approximateCity ? ` near ${session.approximateCity}` : ''}, last seen{' '}
                      {timestamp(session.lastSeenAt)}, is signed out. Its refresh token stops
                      working immediately.
                    </p>
                    <p>This is recorded against your account.</p>
                  </ConfirmButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="space-y-12 border-t border-border px-16 py-12">
        <div>
          <h3 className="text-sm font-semibold text-text">End every session</h3>
          <p className="mt-2 text-xs text-text-muted">
            {sessions.length === 0
              ? 'No live sessions right now.'
              : `${sessions.length} live session(s). Use this when the account may be compromised — it ends all of them, including the owner's.`}
          </p>
        </div>
        <div>
          <label htmlFor="session-reason" className="nx-label">
            Why (at least {JUSTIFICATION_MIN} characters)
          </label>
          <textarea
            id="session-reason"
            className="nx-input"
            rows={2}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            minLength={JUSTIFICATION_MIN}
            maxLength={REASON_MAX}
          />
        </div>
        <ConfirmButton
          label="End all sessions"
          title={`End every session for @${handle}?`}
          confirmLabel="End all sessions"
          pendingLabel="Ending…"
          tone="danger"
          disabled={reason.trim().length < JUSTIFICATION_MIN}
          onConfirm={async () => {
            setResult(null);
            const outcome = await endAllSessions(userId, reason);
            setResult(outcome);
            if (outcome.success) {
              setReason('');
            }
          }}
        >
          <p>
            Every device signed in as @{handle} is signed out, including the owner&rsquo;s. They can
            sign in again with their credentials.
          </p>
          <p className="whitespace-pre-wrap rounded-md bg-surface-sunken p-8 text-xs">
            {reason.trim()}
          </p>
        </ConfirmButton>
      </div>
    </div>
  );
}
