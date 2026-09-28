'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import type { CommunityView, RecommendationView } from '@/lib/types';
import { memberCountLabel, visibilityExplanation, visibilityLabel } from '@/lib/communities';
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
}: {
  recommendation: RecommendationView;
  community: CommunityView;
}) {
  const t = useT();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState<'no' | 'joined' | 'requested'>('no');
  const [dismissed, setDismissed] = useState(false);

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
        {joined === 'no' ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() => {
              setError(null);
              startTransition(async () => {
                const result = await joinCommunity(community.id, community.slug);
                if (!result.ok) {
                  setError(result.error ?? t('discover.joinError'));
                  return;
                }
                // The server's answer, not our guess. See the note at the top of this file.
                setJoined(result.state === 'REQUESTED' ? 'requested' : 'joined');
                void acceptSuggestion('COMMUNITIES', recommendation.candidateId);
              });
            }}
            className="nx-btn-primary px-12 text-xs"
          >
            {t('onboarding.join')}
          </button>
        ) : (
          <span className="text-xs font-medium text-text-muted">
            {joined === 'requested' ? t('onboarding.requested') : t('onboarding.joined')}
          </span>
        )}

        <button
          type="button"
          disabled={isPending}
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
