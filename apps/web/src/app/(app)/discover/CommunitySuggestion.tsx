'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useTransition } from 'react';
import type { CommunityView, RecommendationView } from '@/lib/types';
import {
  memberCountLabel,
  viewerStanding,
  visibilityExplanation,
  visibilityLabel,
} from '@/lib/communities';
import { reasonSentence } from '@/lib/recommendations';
import { joinCommunity } from '../communities/community-actions';
import { acceptSuggestion, dismissSuggestion } from './discover-actions';
import { Avatar } from '../Avatar';
import { useT } from '@/i18n/client';

/**
 * One suggested community, with its reason and its two controls.
 *
 * <h2>Joining has two successful outcomes and the client must not guess which</h2>
 * `joinCommunity` returns `state: 'JOINED' | 'REQUESTED'`, decided server-side by the community's
 * `approvalRequired` — which can change between this card rendering and the button being pressed. So the label
 * comes from the response. Inferring it from `community.approvalRequired` would eventually tell somebody they were
 * waiting when they were already in, which is the exact failure the server's contract is shaped to prevent.
 *
 * <h2>A private community can never appear here</h2>
 * The generator excludes them, so this card never has to handle the case where joining is impossible because the
 * community is invisible. Worth stating because the join button is unconditional and a reader would reasonably
 * wonder.
 */
export function CommunitySuggestion({
  recommendation,
  community,
  viewerId,
}: {
  recommendation: RecommendationView;
  community: CommunityView;
  viewerId?: string;
}) {
  const t = useT();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const standing = viewerStanding(community);
  const [joined, setJoined] = useState<'no' | 'joined' | 'requested' | 'uncertain'>('no');
  const lock = useRef(false);
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    if ((standing === 'member' || standing === 'pending') && joined !== 'no') {
      // A fresh authorized read now owns the label; do not retain a receipt on a later genuine leave.
      setJoined('no');
      setError(null);
      lock.current = false;
    }
  }, [standing, joined]);

  const shown =
    standing === 'member'
      ? 'joined'
      : standing === 'pending'
        ? 'requested'
        : standing === 'joinable'
          ? joined
          : 'no';
  const reason = reasonSentence(recommendation);

  if (dismissed) {
    return (
      <div className="p-12 text-xs text-text-muted" aria-live="polite">
        {t('discover.hidden', { name: community.name })}
      </div>
    );
  }

  return (
    <div className="flex items-start gap-12 p-12">
      <Link
        href={`/c/${community.slug}`}
        className="nx-focusable rounded-full"
        tabIndex={-1}
        aria-hidden="true"
      >
        <Avatar displayName={community.name} size="md" />
      </Link>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-6">
          <Link
            href={`/c/${community.slug}`}
            className="nx-focusable truncate rounded-sm text-sm font-semibold text-text hover:underline"
          >
            {community.name}
          </Link>
          {/*
            The badge is only shown for a community that is not fully public. Every suggestion is at least
            readable, so "Public" on most rows would be noise; "Restricted" tells the reader something.
          */}
          {community.visibility !== 'PUBLIC' ? (
            <span
              title={visibilityExplanation(community.visibility)}
              className="shrink-0 rounded-full border border-border px-6 text-2xs font-medium text-text-muted"
            >
              {visibilityLabel(community.visibility)}
            </span>
          ) : null}
        </div>

        <p className="truncate text-xs text-text-muted">
          @{community.slug}
          <span aria-hidden="true"> · </span>
          {memberCountLabel(community.memberCount)}
        </p>

        {reason ? <p className="mt-2 text-2xs text-text-subtle">{reason}</p> : null}

        {error ? (
          <p role="alert" className="mt-4 text-2xs text-danger">
            {error}
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-4">
        {shown === 'no' && standing === 'joinable' && viewerId ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              if (lock.current) return;
              lock.current = true;
              setError(null);
              startTransition(async () => {
                try {
                  const result = await joinCommunity(community.id, viewerId);
                  if (result.ok && (result.state === 'JOINED' || result.state === 'REQUESTED')) {
                    setJoined(result.state === 'JOINED' ? 'joined' : 'requested');
                    void acceptSuggestion('COMMUNITIES', recommendation.candidateId);
                  } else if (
                    result.ok ||
                    result.code === 'COMMUNITY_DECISION_UNCONFIRMED' ||
                    result.code?.startsWith('COMMUNITY_SCOPE_')
                  ) {
                    setJoined('uncertain');
                    setError(t('communities.membership.unconfirmed'));
                  } else {
                    setError(result.error ?? t('discover.joinError'));
                    lock.current = false;
                  }
                } catch {
                  setJoined('uncertain');
                  setError(t('communities.membership.unconfirmed'));
                }
              });
            }}
            className="nx-btn-primary px-12 text-xs"
          >
            {t('onboarding.join')}
          </button>
        ) : shown === 'joined' || shown === 'requested' ? (
          <span className="text-xs font-medium text-text-muted">
            {shown === 'requested' ? t('onboarding.requested') : t('onboarding.joined')}
          </span>
        ) : shown === 'uncertain' ? (
          <a href={`/c/${encodeURIComponent(community.slug)}`} className="nx-btn-secondary text-xs">
            {t('communities.membership.reviewCommunity')}
          </a>
        ) : null}

        <button
          type="button"
          disabled={isPending || !viewerId}
          aria-label={t('discover.notInterestedIn', { name: community.name })}
          title={t('discover.notInterested')}
          onClick={() => {
            setError(null);
            startTransition(async () => {
              const result = await dismissSuggestion('COMMUNITIES', recommendation.candidateId);
              if (result.ok) {
                setDismissed(true);
              } else {
                setError(result.error ?? t('discover.hideError'));
              }
            });
          }}
          className="nx-btn-ghost px-8 text-xs"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
    </div>
  );
}
