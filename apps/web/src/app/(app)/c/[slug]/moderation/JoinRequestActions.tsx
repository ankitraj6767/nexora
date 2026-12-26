'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import {
  approveJoinRequest,
  denyJoinRequest,
} from '../../../communities/community-moderation-actions';
import type { JoinDecisionScope } from '@/lib/community-moderation-receipt';
import { useModerationScope } from './ModerationScope';
type Operation = { key: string; href: string; kind: 'approve' | 'deny' };
function currentView(op: Operation | null | undefined, key: string) {
  return op?.key === key && typeof window !== 'undefined' && op.href === window.location.href;
}
export function JoinRequestActions({
  scope,
  applicantName,
  allowApproval,
}: {
  scope: JoinDecisionScope;
  applicantName: string;
  allowApproval: boolean;
}) {
  const t = useT(),
    context = useModerationScope(),
    actor = useReactionViewer();
  const key = JSON.stringify(scope),
    currentKey = useRef(key),
    active = useRef<Operation | null>(null),
    reloaded = useRef<Operation | null>(null),
    mounted = useRef(false);
  currentKey.current = key;
  const currentActor = useRef(actor);
  currentActor.current = actor;
  const [denying, setDenying] = useState(false),
    [reason, setReason] = useState(''),
    [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{
    op: Operation;
    result: 'pending' | 'confirmed' | 'unknown';
  } | null>(null);
  const [, startTransition] = useTransition();
  const authorized = actor === scope.viewerId;
  const locked = currentView(progress?.op, key);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (active.current?.key === key) {
        active.current = null;
        context?.release();
      }
    };
  }, [key, context]);
  useEffect(() => {
    if (!progress) return;
    const { op, result } = progress;
    if (!authorized || !currentView(op, key)) {
      if (active.current === op) {
        active.current = null;
        context?.release();
      }
      setProgress((value) => (value?.op === op ? null : value));
      return;
    }
    if (result !== 'confirmed' || active.current !== op || reloaded.current === op) return;
    reloaded.current = op;
    context?.retire(true);
    try {
      window.location.reload();
    } catch {
      /* exact receipt already confirmed */
    }
  }, [progress, key, authorized, context]);
  if (!authorized || !context) return null;
  function run(kind: 'approve' | 'deny') {
    if (
      !context ||
      !mounted.current ||
      currentActor.current !== scope.viewerId ||
      currentKey.current !== key ||
      currentView(active.current, key) ||
      (kind === 'approve' && !allowApproval) ||
      !context.begin()
    )
      return;
    const op = { key, kind, href: window.location.href };
    active.current = op;
    setError(null);
    setProgress({ op, result: 'pending' });
    startTransition(async () => {
      let settled = false;
      try {
        const result =
          kind === 'approve'
            ? await approveJoinRequest(scope)
            : await denyJoinRequest(scope, reason);
        if (
          !mounted.current ||
          currentActor.current !== scope.viewerId ||
          currentKey.current !== key ||
          active.current !== op ||
          !currentView(op, key)
        )
          return;
        if (result.ok) {
          settled = true;
          setProgress({ op, result: 'confirmed' });
        } else if (result.unconfirmed) {
          settled = true;
          setProgress({ op, result: 'unknown' });
          setError(t('communityModeration.decisionUnconfirmed'));
          context.retire(false);
        } else setError(result.error ?? t('communities.actionFailed'));
      } catch {
        if (
          mounted.current &&
          currentActor.current === scope.viewerId &&
          currentKey.current === key &&
          active.current === op &&
          currentView(op, key)
        ) {
          settled = true;
          setProgress({ op, result: 'unknown' });
          setError(t('communityModeration.decisionUnconfirmed'));
          context.retire(false);
        }
      } finally {
        if (!settled && active.current === op) {
          active.current = null;
          context.release();
          setProgress(null);
        }
      }
    });
  }
  return denying ? (
    <div className="space-y-8 rounded-md border border-border p-12">
      <p className="text-2xs text-text">
        {t('communityModeration.requests.denyConfirm', { name: applicantName })}
      </p>
      <div>
        <label htmlFor={`deny-reason-${scope.requestId}`} className="nx-label text-2xs">
          {t('communityModeration.requests.note')}
        </label>
        <input
          id={`deny-reason-${scope.requestId}`}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={500}
          disabled={locked}
          aria-describedby={`deny-hint-${scope.requestId}`}
          className="nx-input text-xs"
        />
        <p id={`deny-hint-${scope.requestId}`} className="mt-4 text-2xs text-text-subtle">
          {t('communityModeration.requests.noteHint', { name: applicantName })}
        </p>
      </div>
      <div className="flex items-center gap-4">
        <button
          type="button"
          onClick={() => run('deny')}
          disabled={locked}
          className="nx-btn-secondary px-12 text-xs"
        >
          {locked && progress?.op.kind === 'deny'
            ? t('communityModeration.requests.denying')
            : t('communityModeration.requests.deny')}
        </button>
        <button
          type="button"
          onClick={() => {
            if (currentView(active.current, key)) return;
            setDenying(false);
            setReason('');
            setError(null);
          }}
          disabled={locked}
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
  ) : (
    <div className="flex flex-wrap items-center gap-8">
      <button
        type="button"
        onClick={() => run('approve')}
        disabled={locked || !allowApproval}
        className="nx-btn-primary px-12 text-xs"
      >
        {locked && progress?.op.kind === 'approve'
          ? t('communityModeration.requests.approving')
          : t('communityModeration.approve')}
      </button>
      <button
        type="button"
        onClick={() => {
          if (!currentView(active.current, key)) setDenying(true);
        }}
        disabled={locked}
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
