'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { unstable_rethrow } from 'next/navigation';
import type { PollView } from '@/lib/types';
import { absoluteTime } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import { votePoll, withdrawPollVote } from './post-actions';
import { useReactionViewer } from './reactions';
import { exactPoll, pollSourceMatchesBaseline } from './poll-receipt';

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
  const viewerId = useReactionViewer();
  const { t } = useLocale();
  const [rendered, setRendered] = useState({ poll, viewerId });
  if (rendered.poll !== poll) setRendered({ poll, viewerId });
  const parsed = exactPoll(poll, poll.id);
  // A signed-in projection without current viewer context must not render its private ballot.
  if (
    !parsed ||
    (interactive && !viewerId) ||
    (!interactive && (parsed.viewerOptionIds?.length ?? 0) > 0) ||
    (rendered.poll === poll && rendered.viewerId !== viewerId)
  )
    return (
      <p role="status" className="text-sm text-text-muted">
        {t('rail.unavailable')}
      </p>
    );
  return (
    <PollBallot
      key={`${viewerId ?? 'anonymous'}:${postId}:${poll.id}:${interactive}`}
      poll={parsed}
      postId={postId}
      interactive={interactive && !!viewerId}
      viewerId={viewerId}
    />
  );
}

function PollBallot({
  poll: initial,
  postId,
  interactive = true,
  viewerId,
}: PollCardProps & { viewerId?: string }) {
  const { t, formatLocale: locale } = useLocale();
  const groupId = useId();
  const card = useRef<HTMLElement | null>(null);
  const inFlight = useRef(false);
  const unresolved = useRef(false);
  const visit = useRef(0);
  const [mounted, setMounted] = useState(false);
  useLayoutEffect(() => {
    setMounted(true);
    return () => {
      visit.current += 1;
    };
  }, []);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [source, setSource] = useState(initial);
  const latestSource = useRef(initial);
  useLayoutEffect(() => {
    latestSource.current = initial;
  }, [initial]);
  const [confirmed, setConfirmed] = useState<{ baseline: PollView; receipt: PollView } | null>(
    null,
  );
  const poll =
    confirmed && pollSourceMatchesBaseline(initial, confirmed.baseline)
      ? confirmed.receipt
      : initial;
  const [selection, setSelection] = useState<string[]>(initial.viewerOptionIds ?? []);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setPending] = useState(false);

  // Equivalent incoming Flight data cannot replace a confirmed ballot or reset a current draft.
  // A genuinely different own ballot or closure retires the local projection.
  if (source !== initial) {
    setSource(initial);
    if (confirmed && !pollSourceMatchesBaseline(initial, confirmed.baseline)) setConfirmed(null);
    if (
      !pollSourceMatchesBaseline(initial, confirmed?.receipt ?? source) &&
      !(confirmed && pollSourceMatchesBaseline(initial, confirmed.baseline)) &&
      !unconfirmed
    ) {
      setSelection(initial.viewerOptionIds ?? []);
      setChanging(false);
    }
  }

  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  const chosen = new Set(poll.viewerOptionIds ?? []);
  const voted = chosen.size > 0;
  const open = !poll.closed && poll.canVote;
  const showBallot = interactive && open && (!voted || changing);

  function lockReview(closed = false) {
    unresolved.current = true;
    setUnconfirmed(true);
    if (closed) setError(t('post.pollClosedNow'));
  }

  async function submit(desired: string[], withdraw: boolean) {
    if (!mounted || !viewerId || inFlight.current || unresolved.current) return;
    inFlight.current = true;
    const epoch = visit.current;
    const baseline = initial;
    const current = () => card.current?.isConnected && visit.current === epoch;
    setPending(true);
    setError(null);
    try {
      const receipt = withdraw
        ? await withdrawPollVote(postId, poll.id, viewerId)
        : await votePoll(postId, poll.id, desired, viewerId);
      if (!current()) return;
      const exact = receipt.ok ? exactPoll(receipt.poll, poll.id, desired) : null;
      if (
        !exact ||
        (!pollSourceMatchesBaseline(latestSource.current, baseline) &&
          !pollSourceMatchesBaseline(latestSource.current, exact))
      ) {
        lockReview(receipt.code === 'POLL_CLOSED');
        return;
      }
      setConfirmed({ baseline, receipt: exact });
      setSelection(exact.viewerOptionIds ?? []);
      setChanging(false);
    } catch (caught) {
      if (!current()) return;
      unstable_rethrow(caught);
      lockReview();
    } finally {
      inFlight.current = false;
      if (current()) setPending(false);
    }
  }

  function vote() {
    if (selection.length === 0) return;
    void submit([...selection], false);
  }

  function withdraw() {
    void submit([], true);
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
          <fieldset
            aria-describedby={`${groupId}-hint`}
            disabled={!mounted || isPending || unconfirmed}
          >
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
              disabled={!mounted || isPending || unconfirmed || selection.length === 0}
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
                disabled={!mounted || isPending || unconfirmed}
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
                disabled={!mounted || isPending || unconfirmed}
                className="nx-btn-ghost px-12 text-xs"
              >
                {t('post.pollChangeVote')}
              </button>
              <button
                type="button"
                onClick={withdraw}
                disabled={!mounted || isPending || unconfirmed}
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
