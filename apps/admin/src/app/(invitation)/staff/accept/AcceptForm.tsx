'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { humanise, shortId } from '@/lib/format';
import { acceptInvitation, switchAccount, type AcceptState } from './actions';

/**
 * The one control on the page: accept. The form posts no fields — the token stays in its httpOnly cookie
 * and is read by the action. Queued submits stop after a confirmed or uncertain result.
 */
export function AcceptForm({ handle }: { handle: string | undefined }) {
  const [state, action, pending] = useActionState<AcceptState, FormData>(async (previous, data) => {
    if (previous.accepted || previous.actionUnconfirmed) return previous;
    try {
      return await acceptInvitation(previous, data);
    } catch {
      return {
        actionUnconfirmed: true,
        error:
          'The invitation acceptance could not be confirmed. Check your current access or ask the inviter to review the invitation before trying again.',
      };
    }
  }, {});
  const accepted = state.accepted;

  if (accepted) {
    return (
      <div role="status" className="space-y-12">
        <p className="rounded-md bg-success-subtle px-12 py-8 text-sm text-success">
          {state.success}
        </p>
        {accepted.outcome === 'APPROVAL_PENDING' ? (
          <p className="text-sm text-text-muted">
            A two-person approval was opened for {humanise(accepted.role)}
            {accepted.approvalId ? (
              <>
                {' '}
                (request <span title={accepted.approvalId}>{shortId(accepted.approvalId)}</span>)
              </>
            ) : null}
            . Nothing more is needed from you; the role applies from your first request after it is
            approved, and lapses if nobody decides within 24 hours.
          </p>
        ) : (
          <p className="text-sm text-text-muted">
            The role applies from your next request. Every action you take in the console is
            recorded against your account.
          </p>
        )}
        <Link href="/" className="nx-btn-primary inline-flex">
          Open the console
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-12">
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      {state.needsFactor ? (
        <p className="text-sm text-text-muted">
          Enrolling a factor does not change a session that was opened without it: sign in again
          with the factor (the button beside Accept does that and brings you back here), then
          accept. This browser remembers the link for an hour; after that, open it from your email
          again.
        </p>
      ) : null}

      {state.actionUnconfirmed ? (
        <div className="space-y-8">
          <p className="text-sm text-text-muted">
            No second acceptance will be sent automatically. Use the current console access or ask
            the person who invited you to check whether the invitation was accepted or awaits
            approval.
          </p>
          <Link href="/" className="nx-btn-secondary inline-flex">
            Check current console access
          </Link>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-8">
        <form action={action}>
          <button
            type="submit"
            className="nx-btn-primary"
            disabled={pending || Boolean(state.actionUnconfirmed)}
          >
            {pending ? 'Accepting…' : 'Accept invitation'}
          </button>
        </form>
        <form action={switchAccount}>
          <button type="submit" className="nx-btn-ghost" disabled={pending}>
            {handle
              ? `Not @${handle}? Sign in with another account`
              : 'Sign in with another account'}
          </button>
        </form>
      </div>
    </div>
  );
}
