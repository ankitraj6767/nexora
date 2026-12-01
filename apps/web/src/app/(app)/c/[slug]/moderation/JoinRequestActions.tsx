'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { approveJoinRequest, denyJoinRequest } from '../../../communities/community-actions';

type ApprovalScope = { communityId: string; slug: string; requestId: string; href: string };

function sameRequest(
  scope: ApprovalScope | null | undefined,
  communityId: string,
  slug: string,
  requestId: string,
) {
  return scope?.communityId === communityId && scope.slug === slug && scope.requestId === requestId;
}

function sameApprovalView(
  scope: ApprovalScope | null | undefined,
  communityId: string,
  slug: string,
  requestId: string,
) {
  return (
    sameRequest(scope, communityId, slug, requestId) &&
    typeof window !== 'undefined' &&
    scope?.href === window.location.href
  );
}

/**
 * Approve / deny for one join request.
 *
 * <h2>Why denying is not framed as permanent</h2>
 * It genuinely is not, and this is the opposite of the message-request queue. A denied applicant may apply again,
 * deliberately: a community's answer can change, and the alternative is a shadow ban nobody chose. So the copy
 * says "they can ask again" — and a moderator who wants a permanent no has a ban, which is a different control on
 * the same page.
 *
 * The applicant is not notified either way, which is also stated: it is the reason a denial is quiet rather than
 * an oversight, and a moderator deciding a queue should know their decision is not being broadcast.
 *
 * <h2>Approval re-checks the ban</h2>
 * Server-side, at the moment of approval rather than when the request was filed — a ban applied in the meantime
 * has to win. So an approval can fail with a refusal even though the row is sitting in the queue, and that is
 * correct rather than a race to paper over.
 */
export function JoinRequestActions({
  communityId,
  slug,
  requestId,
  applicantName,
}: {
  communityId: string;
  slug: string;
  requestId: string;
  applicantName: string;
}) {
  const t = useT();
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isDenialPending, startDenialTransition] = useTransition();
  const [, startApprovalTransition] = useTransition();
  const router = useRouter();

  const activeApproval = useRef<ApprovalScope | null>(null);
  const reloaded = useRef<ApprovalScope | null>(null);
  const [progress, setProgress] = useState<{ scope: ApprovalScope; accepted: boolean } | null>(
    null,
  );
  const approvalLocked = sameApprovalView(progress?.scope, communityId, slug, requestId);
  const controlsLocked = approvalLocked || isDenialPending;

  function approvalInThisView() {
    // Covers a click already queued before the UI renders disabled controls.
    return sameApprovalView(activeApproval.current, communityId, slug, requestId);
  }

  useEffect(
    () => () => {
      // A replaced row cannot discard an operation started for a different row.
      if (sameRequest(activeApproval.current, communityId, slug, requestId)) {
        activeApproval.current = null;
      }
    },
    [communityId, slug, requestId],
  );

  useEffect(() => {
    if (!progress) return;
    const { scope, accepted } = progress;
    if (!sameApprovalView(scope, communityId, slug, requestId)) {
      if (activeApproval.current === scope) activeApproval.current = null;
      // A view that returns to the original URL must not revive an operation skipped during navigation.
      setProgress((current) => (current?.scope === scope ? null : current));
      return;
    }
    if (!accepted || activeApproval.current !== scope || reloaded.current === scope) return;
    reloaded.current = scope;
    // Read the authorized queue, true total and audit together, preserving the entire current URL.
    window.location.reload();
  }, [progress, communityId, slug, requestId]);

  function approve() {
    if (approvalInThisView() || isDenialPending) return;
    const scope = { communityId, slug, requestId, href: window.location.href };
    activeApproval.current = scope;
    setProgress({ scope, accepted: false });
    setError(null);
    startApprovalTransition(async () => {
      let accepted = false;
      try {
        const result = await approveJoinRequest(communityId, requestId);
        if (activeApproval.current !== scope || window.location.href !== scope.href) return;
        if (result.ok) {
          accepted = true;
          setProgress({ scope, accepted: true });
        } else {
          setError(result.error ?? t('communities.actionFailed'));
        }
      } catch {
        if (activeApproval.current === scope && window.location.href === scope.href) {
          setError(t('communities.actionFailed'));
        }
      } finally {
        if (!accepted && activeApproval.current === scope) {
          activeApproval.current = null;
          setProgress(null);
        }
      }
    });
  }

  function run(action: () => Promise<{ ok: boolean; error?: string }>) {
    if (approvalInThisView()) return;
    setError(null);
    startDenialTransition(async () => {
      const result = await action();
      if (result.ok) {
        setDenying(false);
        setReason('');
        // The row leaves the queue as part of the action's revalidation, so there is no confirmation to preserve
        // here — the same constraint that made an in-place label impossible on the message-request queue.
        router.refresh();
      } else {
        setError(result.error ?? t('communities.actionFailed'));
      }
    });
  }

  if (denying) {
    return (
      <div className="space-y-8 rounded-md border border-border p-12">
        <p className="text-2xs text-text">
          {t('communityModeration.requests.denyConfirm', { name: applicantName })}
        </p>
        <div>
          <label htmlFor={`deny-reason-${requestId}`} className="nx-label text-2xs">
            {t('communityModeration.requests.note')}
          </label>
          <input
            id={`deny-reason-${requestId}`}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={500}
            aria-describedby={`deny-hint-${requestId}`}
            className="nx-input text-xs"
          />
          <p id={`deny-hint-${requestId}`} className="mt-4 text-2xs text-text-subtle">
            {t('communityModeration.requests.noteHint', { name: applicantName })}
          </p>
        </div>
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => run(() => denyJoinRequest(communityId, slug, requestId, reason))}
            disabled={controlsLocked}
            className="nx-btn-secondary px-12 text-xs"
          >
            {isDenialPending
              ? t('communityModeration.requests.denying')
              : t('communityModeration.requests.deny')}
          </button>
          <button
            type="button"
            onClick={() => {
              if (approvalInThisView()) return;
              setDenying(false);
              setReason('');
              setError(null);
            }}
            disabled={controlsLocked}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('common.cancel')}
          </button>
        </div>
        {error ? (
          <p role="alert" className="text-2xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-8">
      <button
        type="button"
        onClick={approve}
        disabled={controlsLocked}
        className="nx-btn-primary px-12 text-xs"
      >
        {approvalLocked
          ? t('communityModeration.requests.approving')
          : t('communityModeration.approve')}
      </button>
      <button
        type="button"
        onClick={() => {
          if (!approvalInThisView()) setDenying(true);
        }}
        disabled={controlsLocked}
        className="nx-btn-secondary px-12 text-xs"
      >
        {t('communityModeration.requests.deny')}
      </button>
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
