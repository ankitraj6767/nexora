'use client';

import type { PollView } from '@/lib/types';
import { absoluteTime } from '@/lib/format';
import { useLocale } from '@/i18n/client';

/**
 * A poll, as results.
 *
 * <h2>Read-only, and it says so</h2>
 * `CreatePostRequest.poll` exists and `PostView.poll` is returned, but the API exposes no endpoint to *cast* a
 * vote — `PollService` has the voting logic and no controller maps it. So there is no vote button here: a
 * control that cannot reach an endpoint is exactly the fake affordance brief §69 rules out. The poll renders
 * its question, options and whatever results the server chose to show, with one line saying voting is not
 * available on the web yet.
 *
 * `resultsVisible` false means the server withheld the counts (until close, typically); the options are then
 * listed without numbers rather than as zeros, which would be a false statement about the vote.
 *
 * Percentages are of `totalVotes` (people), not of the sum of option counts (selections), so a
 * multiple-choice poll's bars can sum past 100% — which is correct, and the server documents it.
 */
export function PollCard({ poll }: { poll: PollView }) {
  const { t, formatLocale: locale } = useLocale();
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  const showResults = poll.resultsVisible;
  const chosen = new Set(poll.viewerOptionIds ?? []);

  return (
    <section
      className="mt-12 rounded-md border border-border p-12"
      aria-label={poll.question ?? undefined}
    >
      {poll.question ? (
        <p className="mb-8 text-sm font-semibold text-text">{poll.question}</p>
      ) : null}
      <ul className="space-y-6">
        {poll.options.map((option) => {
          const share =
            showResults && poll.totalVotes > 0 ? (option.voteCount ?? 0) / poll.totalVotes : 0;
          return (
            <li key={option.id} className="relative overflow-hidden rounded-sm bg-surface-sunken">
              {showResults ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-y-0 start-0 bg-accent-subtle"
                  style={{ width: `${Math.round(share * 100)}%` }}
                />
              ) : null}
              <span className="relative flex items-center justify-between gap-8 px-8 py-6 text-sm">
                <span className="min-w-0 text-text">
                  {option.label}
                  {chosen.has(option.id) ? <span className="ms-4 text-accent-text">✓</span> : null}
                </span>
                {showResults ? (
                  <span className="shrink-0 text-xs font-medium text-text-muted">
                    {percent.format(share)}
                  </span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="mt-8 flex flex-wrap gap-x-8 text-xs text-text-muted">
        <span>{t('post.pollVotes', { count: poll.totalVotes })}</span>
        {poll.closed ? (
          <span>· {t('post.pollClosed')}</span>
        ) : poll.closesAt ? (
          <span>· {t('post.pollClosesAt', { time: absoluteTime(poll.closesAt, locale) })}</span>
        ) : null}
        {!showResults && !poll.closed ? <span>· {t('post.pollResultsHidden')}</span> : null}
      </p>
      {!poll.closed ? (
        <p className="mt-4 text-2xs text-text-subtle">{t('post.pollVotingUnavailable')}</p>
      ) : null}
    </section>
  );
}
