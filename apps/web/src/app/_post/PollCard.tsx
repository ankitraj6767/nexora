'use client';

import { useId, useRef, useState, useTransition } from 'react';
import { unstable_rethrow, useRouter } from 'next/navigation';
import type { PollView } from '@/lib/types';
import { absoluteTime } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import { votePoll, withdrawPollVote } from './post-actions';

/**
 * A poll: a ballot while it is open, results once the viewer has voted or it has closed.
 *
 * <h2>Everything comes from the server's `PollView`</h2>
 * `canVote` decides whether a ballot is offered (open, and signed in), `resultsVisible` whether counts are drawn,
 * and `viewerOptionIds` which options are the viewer's. After a vote or a withdrawal the returned `PollView`
 * replaces the local copy outright — it is the poll as this viewer now sees it, so nothing is recomputed here.
 * That is also why voting is not optimistic: the counts are withheld until the vote lands, so there is nothing
 * honest to show before the server answers.
 *
 * `resultsVisible` false means the server withheld the counts; the options are then listed without numbers
 * rather than as zeros, which would be a false statement about the vote.
 *
 * Percentages are of `totalVotes` (people), not of the sum of option counts (selections), so a
 * multiple-choice poll's bars can sum past 100% — which is correct, and the server documents it.
 *
 * <h2>Single and multiple choice</h2>
 * A radio group for single-choice and checkboxes for multiple-choice, inside a `fieldset` named by the question,
 * so arrow keys move between radios and Space toggles checkboxes — the platform's own keyboard model. The ballot
 * sent is always the whole selection: the server replaces the previous one.
 */
type PollCardProps = {
  poll: PollView;
  postId: string;
  /** False for an anonymous reader: no ballot, just whatever the server chose to show. */
  interactive?: boolean;
};

export function PollCard({ poll, postId, interactive = true }: PollCardProps) {
  return (
    <PollBallot
      key={`${postId}:${poll.id}:${interactive}`}
      poll={poll}
      postId={postId}
      interactive={interactive}
    />
  );
}

function PollBallot({ poll: initial, postId, interactive = true }: PollCardProps) {
  const { t, formatLocale: locale } = useLocale();
  const router = useRouter();
  const groupId = useId();
  const card = useRef<HTMLElement | null>(null);
  const inFlight = useRef(false);
  const unresolved = useRef(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [source, setSource] = useState(initial);
  const [poll, setPoll] = useState(initial);
  const [selection, setSelection] = useState<string[]>(initial.viewerOptionIds ?? []);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  // A fresh server render (after a refresh) replaces local state, without an effect.
  if (source !== initial) {
    setSource(initial);
    setPoll(initial);
    setSelection(initial.viewerOptionIds ?? []);
    setChanging(false);
  }

  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  const chosen = new Set(poll.viewerOptionIds ?? []);
  const voted = chosen.size > 0;
  const open = !poll.closed && poll.canVote;
  const showBallot = interactive && open && (!voted || changing);

  function settle(result: { ok: boolean; error?: string; code?: string; poll?: PollView }) {
    if (result.ok && result.poll) {
      setPoll(result.poll);
      setSelection(result.poll.viewerOptionIds ?? []);
      setChanging(false);
      return;
    }
    if (result.code === 'POLL_CLOSED') {
      // Closed between render and click. Say so, and fetch the final results the server now shows.
      setPoll({ ...poll, closed: true, canVote: false });
      setChanging(false);
      setError(t('post.pollClosedNow'));
      router.refresh();
      return;
    }
    setError(result.error ?? t('post.pollVoteFailed'));
  }

  function submit(readReceipt: () => ReturnType<typeof votePoll>) {
    if (inFlight.current || unresolved.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const receipt = await readReceipt().catch((caught: unknown) => {
          if (card.current?.isConnected) unstable_rethrow(caught);
          return null;
        });
        if (!card.current?.isConnected) return;
        if (receipt === null) {
          // The request may have landed; do not replay it or claim the previous ballot is current.
          unresolved.current = true;
          setUnconfirmed(true);
          return;
        }
        settle(receipt);
      } finally {
        inFlight.current = false;
      }
    });
  }

  function vote() {
    if (selection.length === 0) return;
    submit(() => votePoll(postId, poll.id, selection));
  }

  function withdraw() {
    submit(() => withdrawPollVote(postId, poll.id));
  }

  function toggle(optionId: string, checked: boolean) {
    setSelection((current) =>
      poll.multipleChoice
        ? checked
          ? [...current.filter((id) => id !== optionId), optionId]
          : current.filter((id) => id !== optionId)
        : [optionId],
    );
  }

  return (
    <section
      ref={card}
      className="mt-12 rounded-md border border-border p-12"
      aria-label={poll.question ?? t('composer.pollLegend')}
    >
      {unconfirmed ? (
        <div className="mb-8 space-y-4">
          <p role="alert" className="text-xs text-danger">
            {t('post.pollOutcomeUnknown')}
          </p>
          {/* An explicit document GET reads the exact post without replaying the ballot. */}
          <a href={`/p/${encodeURIComponent(postId)}`} className="nx-btn-secondary px-12 text-xs">
            {t('post.pollCheckCurrent')}
          </a>
        </div>
      ) : null}
      {showBallot ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            vote();
          }}
        >
          <fieldset aria-describedby={`${groupId}-hint`} disabled={unconfirmed}>
            <legend className="mb-8 text-sm font-semibold text-text">
              {poll.question ?? t('composer.pollLegend')}
            </legend>
            <p id={`${groupId}-hint`} className="mb-8 text-xs text-text-muted">
              {poll.multipleChoice ? t('post.pollChooseMany') : t('post.pollChooseOne')}
            </p>
            <ul className="space-y-6">
              {poll.options.map((option) => {
                const inputId = `${groupId}-${option.id}`;
                const checked = selection.includes(option.id);
                return (
                  <li key={option.id}>
                    <label
                      htmlFor={inputId}
                      className={`flex min-h-tap cursor-pointer items-center gap-8 rounded-sm border px-8 py-6 text-sm text-text ${
                        checked
                          ? 'border-accent bg-accent-subtle'
                          : 'border-border bg-surface-sunken'
                      }`}
                    >
                      <input
                        id={inputId}
                        type={poll.multipleChoice ? 'checkbox' : 'radio'}
                        name={`poll-${poll.id}`}
                        value={option.id}
                        checked={checked}
                        onChange={(event) => toggle(option.id, event.target.checked)}
                        className="nx-focusable size-16 shrink-0 accent-accent"
                      />
                      <span className="min-w-0 break-words">{option.label}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
          <div className="mt-8 flex flex-wrap items-center gap-8">
            <button
              type="submit"
              disabled={isPending || unconfirmed || selection.length === 0}
              className="nx-btn-primary px-16 text-xs"
            >
              <span aria-live="polite">
                {isPending ? t('post.pollVoting') : t('post.pollVote')}
              </span>
            </button>
            {changing ? (
              <button
                type="button"
                onClick={() => {
                  setChanging(false);
                  setSelection(poll.viewerOptionIds ?? []);
                  setError(null);
                }}
                disabled={isPending || unconfirmed}
                className="nx-btn-ghost px-12 text-xs"
              >
                {t('post.pollKeepVote')}
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <>
          {poll.question ? (
            <p className="mb-8 text-sm font-semibold text-text">{poll.question}</p>
          ) : null}
          <ul className="space-y-6">
            {poll.options.map((option) => {
              const share =
                poll.resultsVisible && poll.totalVotes > 0
                  ? (option.voteCount ?? 0) / poll.totalVotes
                  : 0;
              return (
                <li
                  key={option.id}
                  className="relative overflow-hidden rounded-sm bg-surface-sunken"
                >
                  {poll.resultsVisible ? (
                    <span
                      aria-hidden="true"
                      className="absolute inset-y-0 start-0 bg-accent-subtle"
                      style={{ width: `${Math.round(share * 100)}%` }}
                    />
                  ) : null}
                  <span className="relative flex items-center justify-between gap-8 px-8 py-6 text-sm">
                    <span className="min-w-0 break-words text-text">
                      {option.label}
                      {chosen.has(option.id) ? (
                        <span className="ms-4 text-accent-text">
                          <span aria-hidden="true">✓</span>
                          <span className="sr-only"> ({t('post.pollYourVote')})</span>
                        </span>
                      ) : null}
                    </span>
                    {poll.resultsVisible ? (
                      <span className="shrink-0 text-xs font-medium text-text-muted">
                        {percent.format(share)}
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
          {interactive && open && voted ? (
            <div className="mt-8 flex flex-wrap items-center gap-8">
              <button
                type="button"
                onClick={() => {
                  setChanging(true);
                  setError(null);
                }}
                disabled={isPending || unconfirmed}
                className="nx-btn-ghost px-12 text-xs"
              >
                {t('post.pollChangeVote')}
              </button>
              <button
                type="button"
                onClick={withdraw}
                disabled={isPending || unconfirmed}
                className="nx-btn-ghost px-12 text-xs"
              >
                <span aria-live="polite">
                  {isPending ? t('post.pollWithdrawing') : t('post.pollWithdraw')}
                </span>
              </button>
            </div>
          ) : null}
        </>
      )}

      {error ? (
        <p role="alert" className="mt-8 text-xs text-danger">
          {error}
        </p>
      ) : null}

      <p className="mt-8 flex flex-wrap gap-x-8 text-xs text-text-muted" aria-live="polite">
        <span>{t('post.pollVotes', { count: poll.totalVotes })}</span>
        {poll.closed ? (
          <span>· {t('post.pollClosed')}</span>
        ) : poll.closesAt ? (
          <span>· {t('post.pollClosesAt', { time: absoluteTime(poll.closesAt, locale) })}</span>
        ) : null}
        {!poll.resultsVisible && !poll.closed ? (
          <span>
            <span aria-hidden="true">· </span>
            <span>
              {t(showBallot ? 'post.pollResultsHiddenCanVote' : 'post.pollResultsHidden')}
            </span>
          </span>
        ) : null}
      </p>
    </section>
  );
}
