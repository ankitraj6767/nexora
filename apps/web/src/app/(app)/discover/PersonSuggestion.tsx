'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useTransition } from 'react';
import type { ProfileSummary, RecommendationDomain, RecommendationView } from '@/lib/types';
import { reasonSentence } from '@/lib/recommendations';
import { dismissPerson, followFromSuggestion } from './discover-actions';
import type { OwnListScope } from '../settings/own-list-scope';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
import { Avatar } from '../Avatar';
import { useT } from '@/i18n/client';
import { useAnalytics } from '../../_analytics/AnalyticsProvider';

/**
 * One suggested account, with its reason and its two controls.
 *
 * <h2>Current owner, exact relationship and optional bookkeeping</h2>
 * Follow is an explicit durable result, including a pending request. A stale owner,
 * mismatched or lost receipt retires the card. Optional recommendation acceptance is
 * recorded only for an acknowledged transition, never instead of the relationship.
 *
 * <h2>Dismissal is not optimistic</h2>
 * It removes something from view, and showing it as gone before the server agrees would leave the user believing
 * they had suppressed a suggestion that will be back on the next refresh. `PostCard` makes the same distinction
 * for the same reason: reacting is optimistic, hiding is not.
 */
export function PersonSuggestion({
  recommendation,
  person,
  domain,
  owner,
  reviewHref = '/discover',
}: {
  recommendation: RecommendationView;
  person: ProfileSummary;
  domain: RecommendationDomain;
  owner: OwnListScope | null;
  reviewHref?: string;
}) {
  const t = useT();
  const [isPending, startTransition] = useTransition();
  const { track } = useAnalytics();
  const [error, setError] = useState<string | null>(null);
  const [followed, setFollowed] = useState<'no' | 'yes' | 'requested'>('no');
  const [dismissed, setDismissed] = useState(false);
  const [retired, setRetired] = useState(false);
  const lock = useRef(false),
    retiredRef = useRef(false),
    mounted = useRef(true),
    followComplete = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner?.userId, owner?.binding, person.userId, domain]);
  function retire() {
    retiredRef.current = true;
    if (mounted.current) {
      setRetired(true);
      setError(t('discover.suggestionUnconfirmed'));
    }
  }
  function act(kind: 'follow' | 'dismiss') {
    if (
      lock.current ||
      retiredRef.current ||
      dismissed ||
      !owner ||
      recommendation.candidateId !== person.userId ||
      recommendation.domain !== domain
    )
      return;
    if (kind === 'follow' && (followed !== 'no' || followComplete.current)) return;
    lock.current = true;
    const path = window.location.pathname;
    const current = () => mounted.current && window.location.pathname === path;
    setError(null);
    startTransition(async () => {
      try {
        if (kind === 'follow') {
          const result = await followFromSuggestion(owner, domain, person.userId);
          if (!current()) return;
          if (
            !result.ok ||
            typeof result.pending !== 'boolean' ||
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
          followComplete.current = true;
          setFollowed(result.pending ? 'requested' : 'yes');
          if (result.changed)
            try {
              track('follow_created', {
                targetUserId: person.userId,
                source: 'suggestion',
                requiredApproval: result.pending,
              });
            } catch {
              /* Analytics is not relationship confirmation. */
            }
        } else {
          const result = await dismissPerson(owner, domain, person.userId);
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
    recommendation.candidateId !== person.userId ||
    recommendation.domain !== domain
  )
    return (
      <div role="alert" className="p-12 text-sm">
        <p>{error ?? t('discover.suggestionUnconfirmed')}</p>
        <a href={reviewHref} className="nx-btn-secondary mt-8">
          {t('discover.reviewSuggestions')}
        </a>
      </div>
    );

  const reason = reasonSentence(recommendation);

  if (dismissed) {
    // Confirmed by the server, not assumed. No undo control, because there is no un-dismiss endpoint — and a
    // button that silently did nothing would be worse than saying the suppression is permanent.
    return (
      <div className="p-12 text-xs text-text-muted" aria-live="polite">
        {t('discover.hidden', { name: person.displayName ?? `@${person.handle}` })}
      </div>
    );
  }

  return (
    <div className="flex items-start gap-12 p-12">
      <Link
        href={`/u/${person.handle}`}
        className="nx-focusable rounded-full"
        tabIndex={-1}
        aria-hidden="true"
      >
        <Avatar
          displayName={person.displayName ?? person.handle ?? t('common.someone')}
          size="md"
        />
      </Link>

      <div className="min-w-0 flex-1">
        <Link
          href={`/u/${person.handle}`}
          className="nx-focusable block truncate rounded-sm text-sm font-semibold text-text hover:underline"
        >
          {person.displayName ?? `@${person.handle}`}
        </Link>
        <p className="truncate text-xs text-text-muted">@{person.handle}</p>

        {/*
          The reason, when there is one. `reasonSentence` returns undefined for a code this client does not
          recognise, and nothing is rendered rather than the raw code — the server's own contract says an
          unrecognised code must render as no explanation.
        */}
        {reason ? <p className="mt-2 text-2xs text-text-subtle">{reason}</p> : null}

        {error ? (
          <p role="alert" className="mt-4 text-2xs text-danger">
            {error}
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-4">
        {followed === 'no' ? (
          <button
            type="button"
            disabled={isPending}
            onClick={() => act('follow')}
            className="nx-btn-primary px-12 text-xs"
          >
            {t('tags.follow')}
          </button>
        ) : (
          <span className="text-xs font-medium text-text-muted">
            {followed === 'requested' ? t('onboarding.requested') : t('discover.following')}
          </span>
        )}

        <button
          type="button"
          disabled={isPending}
          aria-label={t('discover.notInterestedIn', {
            name: person.displayName ?? person.handle ?? '',
          })}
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
