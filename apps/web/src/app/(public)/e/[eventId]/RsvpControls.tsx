'use client';

import { useOptimistic, useState, useTransition } from 'react';
import type { EventView, RsvpStatus } from '@/lib/types';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { respondToEvent } from '@/app/(app)/events/event-actions';

const CHOICES: { value: RsvpStatus; label: MessageKey; hint: MessageKey }[] = [
  { value: 'GOING', label: 'events.rsvp.going', hint: 'events.rsvp.goingHint' },
  { value: 'INTERESTED', label: 'events.rsvp.interested', hint: 'events.rsvp.interestedHint' },
  { value: 'NOT_GOING', label: 'events.rsvp.notGoing', hint: 'events.rsvp.notGoingHint' },
];

/**
 * The RSVP control.
 *
 * <h2>The answer is optimistic; the joining link is not</h2>
 * Which button looks selected updates immediately, because that is the user's own choice and a round trip to see
 * it register feels broken. The **joining link does not** — it is revealed by re-rendering from the server's
 * response, never by the client deciding that `GOING` means the link is now available.
 *
 * That split is deliberate and it is the whole reason this component holds the returned `EventView`. The link is
 * withheld server-side from anybody who has not committed, so a client that revealed it on the strength of its
 * own optimistic state would either show a link it does not have (rendering `undefined`) or, worse, keep showing
 * a stale one after the user changed their answer to "can't go". Neither is a display bug: an event's joining
 * link is the thing the audience rules exist to protect.
 *
 * <h2>Answering the same way twice is not an error</h2>
 * The server is idempotent here, so a double-tap is a no-op rather than a failure. The control still guards
 * against re-submitting while pending, because two in-flight answers can land out of order and the loser would
 * overwrite the winner.
 */
export function RsvpControls({ event }: { event: EventView }) {
  const t = useT();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // The authoritative copy, replaced wholesale from each server response. Seeded from the server-rendered event.
  const [current, setCurrent] = useState(event);

  const [optimisticRsvp, applyOptimistic] = useOptimistic(
    current.viewerRsvp,
    (_state, next: RsvpStatus) => next,
  );

  function respond(status: RsvpStatus) {
    if (isPending || optimisticRsvp === status) {
      return;
    }
    setError(null);
    startTransition(async () => {
      applyOptimistic(status);
      const result = await respondToEvent(current.id, status);
      if (result.ok && result.event) {
        // The server's view, including whether `onlineUrl` is now present or withdrawn.
        setCurrent(result.event);
      } else {
        // No manual rollback: useOptimistic discards the optimistic value when the transition ends. Surfacing
        // the reason is the part that needs doing.
        setError(result.error ?? t('events.rsvp.saveError'));
      }
    });
  }

  return (
    <div className="space-y-12">
      <div
        role="group"
        aria-label={t('events.rsvp.yourAnswer')}
        className="flex flex-wrap gap-8"
        aria-describedby="rsvp-hint"
      >
        {CHOICES.map((choice) => {
          const selected = optimisticRsvp === choice.value;
          return (
            <button
              key={choice.value}
              type="button"
              onClick={() => respond(choice.value)}
              disabled={isPending}
              // aria-pressed rather than a radio group: these are three buttons that each perform a write, and
              // a radio group would imply the answer is not saved until something is submitted.
              aria-pressed={selected}
              title={t(choice.hint)}
              className={selected ? 'nx-btn-primary' : 'nx-btn-secondary'}
            >
              {t(choice.label)}
            </button>
          );
        })}
      </div>

      <p id="rsvp-hint" className="text-2xs text-text-subtle">
        {optimisticRsvp
          ? t(
              CHOICES.find((choice) => choice.value === optimisticRsvp)?.hint ??
                'events.rsvp.saved',
            )
          : t('events.rsvp.notAnswered')}
      </p>

      {/*
        The joining link, and the three states it has.

        Present: the viewer manages the event or has committed. Withheld: an online event they have not committed
        to — said in prose, because a gap where a link should be reads as missing data rather than as a rule
        working. Absent entirely: the event is not online, so there is nothing to say.
      */}
      {current.online ? (
        current.onlineUrl ? (
          <p className="text-sm">
            <span className="text-text-muted">{t('events.rsvp.joiningLink')}</span>
            <a
              href={current.onlineUrl}
              rel="noreferrer noopener"
              target="_blank"
              className="nx-focusable rounded-sm font-medium text-accent-text underline"
            >
              {current.onlineUrl}
            </a>
          </p>
        ) : (
          <p className="text-xs text-text-muted">{t('events.rsvp.linkLater')}</p>
        )
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}

      <p aria-live="polite" className="sr-only">
        {isPending ? t('events.rsvp.savingAnswer') : ''}
      </p>
    </div>
  );
}
