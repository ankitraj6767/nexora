'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';
import type { ProfileSummary, RecommendationDomain, RecommendationView } from '@/lib/types';
import { reasonSentence } from '@/lib/recommendations';
import { follow } from '../graph-actions';
import { acceptSuggestion, dismissSuggestion } from './discover-actions';
import { Avatar } from '../Avatar';

/**
 * One suggested account, with its reason and its two controls.
 *
 * <h2>Following and reporting the acceptance are two calls, and the second is allowed to fail</h2>
 * The server deliberately does not infer an acceptance from the follow itself: a follow has many origins, and
 * attributing every one to the recommender would make the accept rate meaningless. So the client reports it.
 *
 * That means the follow is the outcome the user cares about and the acceptance is bookkeeping. If the follow
 * succeeds and the acceptance call fails, the user has followed somebody and the metric is one short — so the
 * error is swallowed rather than surfaced. Telling somebody "we could not record that" about a follow that plainly
 * worked would be reporting our own accounting problem as their failure.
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
}: {
  recommendation: RecommendationView;
  person: ProfileSummary;
  domain: RecommendationDomain;
}) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [followed, setFollowed] = useState<'no' | 'yes' | 'requested'>('no');
  const [dismissed, setDismissed] = useState(false);

  const reason = reasonSentence(recommendation);

  if (dismissed) {
    // Confirmed by the server, not assumed. No undo control, because there is no un-dismiss endpoint — and a
    // button that silently did nothing would be worse than saying the suppression is permanent.
    return (
      <div className="p-12 text-xs text-text-muted" aria-live="polite">
        Hidden. We will not suggest {person.displayName ?? `@${person.handle}`} again.
      </div>
    );
  }

  return (
    <div className="flex items-start gap-12 p-12">
      <Link href={`/u/${person.handle}`} className="nx-focusable rounded-full">
        <Avatar displayName={person.displayName ?? person.handle ?? 'Someone'} size="md" />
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
            onClick={() => {
              setError(null);
              startTransition(async () => {
                const result = await follow(person.userId, person.handle);
                if (!result.ok) {
                  setError(result.error ?? 'We could not follow that account.');
                  return;
                }
                // `pending` is a success, not a failure: the target has follow approval on, so the edge exists
                // in PENDING and grants no visibility yet. The button has to say "Requested" rather than
                // claiming a follow that has not happened.
                setFollowed(result.pending ? 'requested' : 'yes');
                // Bookkeeping. Deliberately unchecked — see the note at the top of this file.
                void acceptSuggestion(domain, recommendation.candidateId);
              });
            }}
            className="nx-btn-primary px-12 text-xs"
          >
            Follow
          </button>
        ) : (
          <span className="text-xs font-medium text-text-muted">
            {followed === 'requested' ? 'Requested' : 'Following'}
          </span>
        )}

        <button
          type="button"
          disabled={isPending}
          aria-label={`Not interested in ${person.displayName ?? person.handle}`}
          title="Not interested"
          onClick={() => {
            setError(null);
            startTransition(async () => {
              const result = await dismissSuggestion(domain, recommendation.candidateId);
              if (result.ok) {
                setDismissed(true);
              } else {
                setError(result.error ?? 'We could not hide that suggestion.');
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
