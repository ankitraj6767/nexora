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
import { joinSuggestedCommunity, dismissSuggestedCommunity } from './discover-actions';
import type { OwnListScope } from '../settings/own-list-scope';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
import { Avatar } from '../Avatar';
import { useT } from '@/i18n/client';

/**
 * One suggested community, with its reason and its two controls.
 *
 * The native JOINED/REQUESTED response and current own membership read own the
 * label; approval settings can change between rendering and the explicit click.
 * A fresh current owner is required before optional acceptance or dismissal.
 * A newly withheld, banned or quarantined community is never acted on here.
 */
export function CommunitySuggestion({
  recommendation,
  community,
  owner,
  reviewHref = '/discover',
}: {
  recommendation: RecommendationView;
  community: CommunityView;
  owner: OwnListScope | null;
  reviewHref?: string;
}) {
  const t = useT();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const standing = viewerStanding(community);
  const [joined, setJoined] = useState<'no' | 'joined' | 'requested'>('no');
  const lock = useRef(false),
    retiredRef = useRef(false),
    mounted = useRef(true),
    joinComplete = useRef(false);
  const [dismissed, setDismissed] = useState(false);
  const [retired, setRetired] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner?.userId, owner?.binding, community.id]);
  useEffect(() => {
    if ((standing === 'member' || standing === 'pending') && joined !== 'no') {
      setJoined('no');
      setError(null);
      lock.current = false;
      joinComplete.current = false;
    }
  }, [standing, joined]);
  function retire() {
    retiredRef.current = true;
    if (mounted.current) {
      setRetired(true);
      setError(t('discover.suggestionUnconfirmed'));
    }
  }
  function act(kind: 'join' | 'dismiss') {
    if (
      lock.current ||
      retiredRef.current ||
      dismissed ||
      !owner ||
      recommendation.domain !== 'COMMUNITIES' ||
      recommendation.candidateId !== community.id
    )
      return;
    if (kind === 'join' && (standing !== 'joinable' || joined !== 'no' || joinComplete.current))
      return;
    lock.current = true;
    const path = window.location.pathname;
    const current = () => mounted.current && window.location.pathname === path;
    setError(null);
    startTransition(async () => {
      try {
        if (kind === 'join') {
          const result = await joinSuggestedCommunity(owner, community.id);
          if (!current()) return;
          if (
            !result.ok ||
            (result.state !== 'JOINED' && result.state !== 'REQUESTED') ||
            typeof result.changed !== 'boolean'
          ) {
            retire();
            return;
          }
          if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
            retire();
            return;
          }
          if (!current()) return;
          joinComplete.current = true;
          setJoined(result.state === 'JOINED' ? 'joined' : 'requested');
        } else {
          const result = await dismissSuggestedCommunity(owner, community.id);
          if (!current()) return;
          if (!result.ok || !(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
            retire();
            return;
          }
          if (!current()) return;
          retiredRef.current = true;
          setDismissed(true);
        }
      } catch {
        if (current()) retire();
      } finally {
        lock.current = false;
      }
    });
  }
  if (
    retired ||
    !owner ||
    recommendation.domain !== 'COMMUNITIES' ||
    recommendation.candidateId !== community.id ||
    community.canRead !== true ||
    community.viewerBanned ||
    community.quarantined
  )
    return (
      <div role="alert" className="p-12 text-sm">
        <p>{error ?? t('discover.suggestionUnconfirmed')}</p>
        <a href={reviewHref} className="nx-btn-secondary mt-8">
          {t('discover.reviewSuggestions')}
        </a>
      </div>
    );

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
        {shown === 'no' && standing === 'joinable' && owner ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() => act('join')}
            className="nx-btn-primary px-12 text-xs"
          >
            {t('onboarding.join')}
          </button>
        ) : shown === 'joined' || shown === 'requested' ? (
          <span className="text-xs font-medium text-text-muted">
            {shown === 'requested' ? t('onboarding.requested') : t('onboarding.joined')}
          </span>
        ) : null}

        <button
          type="button"
          disabled={isPending || !owner}
          aria-label={t('discover.notInterestedIn', { name: community.name })}
          title={t('discover.notInterested')}
          onClick={() => act('dismiss')}
          className="nx-btn-ghost px-8 text-xs"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
    </div>
  );
}
