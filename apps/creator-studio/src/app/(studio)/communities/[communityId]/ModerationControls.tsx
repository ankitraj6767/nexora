'use client';

import { useRef, useState, useTransition } from 'react';
import {
  approveJoinRequest,
  approvePendingPost,
  denyJoinRequest,
  rejectPendingPost,
  type ModerationResult,
} from '../actions';

/**
 * Approve / deny a join request, and approve / reject a held post.
 *
 * The studio's two-tap confirmation, as on the content library: the first tap names the consequence and
 * offers Confirm and Cancel, the second performs it. Both directions are confirmed, because approving a
 * member or publishing a post is as hard to take back as refusing them — the member is in, the post has
 * been seen.
 *
 * After a decision the row collapses to the outcome, announced with `role="status"`. The page is not
 * revalidated: that would re-render it without the decided item and unmount the outcome before it could
 * be read. The counts refresh on the next navigation, because the page is dynamic and uncached.
 */
function useDecision() {
  const [result, setResult] = useState<ModerationResult | null>(null);
  const [pending, startTransition] = useTransition();
  const gate = useRef(false);
  const decide = (action: () => Promise<ModerationResult>) => {
    if (gate.current) return;
    gate.current = true;
    setResult(null);
    startTransition(async () => {
      let outcome: ModerationResult;
      try {
        outcome = await action();
      } catch {
        outcome = {
          error:
            'The moderation decision could not be confirmed. Refresh the queue before trying again.',
          check: true,
        };
      }
      setResult(outcome);
      if (!outcome.success && !outcome.check) gate.current = false;
    });
  };
  return { result, pending, decide };
}

function Outcome({ result }: { result: ModerationResult | null }) {
  if (result?.success || result?.check) {
    return (
      <div className="space-y-8">
        {result.success ? (
          <p role="status" className="text-sm text-success">
            {result.success}
          </p>
        ) : (
          <p role="alert" className="text-sm text-danger">
            {result.error}
          </p>
        )}
        <button type="button" className="nx-btn-secondary" onClick={() => window.location.reload()}>
          {result.success ? 'Refresh queue' : 'Check current queue'}
        </button>
      </div>
    );
  }
  if (result?.error)
    return (
      <p role="alert" className="text-sm text-danger">
        {result.error}
      </p>
    );
  return null;
}

export function JoinRequestControls({
  communityId,
  requestId,
  applicant,
}: {
  communityId: string;
  requestId: string;
  applicant: string;
}) {
  const { result, pending, decide } = useDecision();
  const [confirming, setConfirming] = useState<'approve' | 'deny' | null>(null);
  const [reason, setReason] = useState('');

  if (result?.success || result?.check) {
    return <Outcome result={result} />;
  }

  return (
    <div className="space-y-8">
      <Outcome result={result} />
      {confirming === null ? (
        <div className="flex flex-wrap gap-8">
          <button type="button" className="nx-btn-primary" onClick={() => setConfirming('approve')}>
            Approve
          </button>
          <button type="button" className="nx-btn-secondary" onClick={() => setConfirming('deny')}>
            Deny
          </button>
        </div>
      ) : (
        <div className="space-y-8 rounded-md border border-border p-12">
          <p className="text-sm text-text">
            {confirming === 'approve'
              ? `Let ${applicant} in? They become a member straight away.`
              : `Deny ${applicant}? They are not told why, or told at all — the request just leaves their list.`}
          </p>
          {confirming === 'deny' ? (
            <div>
              <label htmlFor={`deny-${requestId}`} className="nx-label">
                Note for other moderators{' '}
                <span className="font-normal text-text-muted">(optional, never shown to them)</span>
              </label>
              <textarea
                id={`deny-${requestId}`}
                className="nx-input"
                rows={2}
                maxLength={500}
                disabled={pending}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap gap-8">
            <button
              type="button"
              className={confirming === 'approve' ? 'nx-btn-primary' : 'nx-btn-danger'}
              disabled={pending}
              onClick={() =>
                decide(() =>
                  confirming === 'approve'
                    ? approveJoinRequest(communityId, requestId)
                    : denyJoinRequest(communityId, requestId, reason),
                )
              }
            >
              {pending ? 'Saving…' : confirming === 'approve' ? 'Confirm approve' : 'Confirm deny'}
            </button>
            <button
              type="button"
              className="nx-btn-ghost"
              disabled={pending}
              onClick={() => setConfirming(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function PendingPostControls({
  communityId,
  postId,
}: {
  communityId: string;
  postId: string;
}) {
  const { result, pending, decide } = useDecision();
  const [confirming, setConfirming] = useState<'approve' | 'reject' | null>(null);

  if (result?.success || result?.check) {
    return <Outcome result={result} />;
  }

  return (
    <div className="space-y-8">
      <Outcome result={result} />
      {confirming === null ? (
        <div className="flex flex-wrap gap-8">
          <button type="button" className="nx-btn-primary" onClick={() => setConfirming('approve')}>
            Publish
          </button>
          <button
            type="button"
            className="nx-btn-secondary"
            onClick={() => setConfirming('reject')}
          >
            Reject
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-8">
          <span className="text-sm text-text-muted">
            {confirming === 'approve'
              ? 'Publish this to every member?'
              : 'Reject this post? The author is not notified.'}
          </span>
          <button
            type="button"
            className={confirming === 'approve' ? 'nx-btn-primary' : 'nx-btn-danger'}
            disabled={pending}
            onClick={() =>
              decide(() =>
                confirming === 'approve'
                  ? approvePendingPost(communityId, postId)
                  : rejectPendingPost(communityId, postId),
              )
            }
          >
            {pending ? 'Saving…' : 'Confirm'}
          </button>
          <button
            type="button"
            className="nx-btn-ghost"
            disabled={pending}
            onClick={() => setConfirming(null)}
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
