'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import type { EventView, RsvpStatus } from '@/lib/types';
import { useT } from '@/i18n/client';
import type { MessageKey } from '@/i18n/translate';
import { respondToEvent } from '@/app/(app)/events/event-actions';

const CHOICES: { value: RsvpStatus; label: MessageKey; hint: MessageKey }[] = [
  { value: 'GOING', label: 'events.rsvp.going', hint: 'events.rsvp.goingHint' },
  { value: 'INTERESTED', label: 'events.rsvp.interested', hint: 'events.rsvp.interestedHint' },
  { value: 'NOT_GOING', label: 'events.rsvp.notGoing', hint: 'events.rsvp.notGoingHint' },
];

type RsvpOperation = { eventId: string; href: string; status: RsvpStatus };

function sameView(scope: RsvpOperation, eventId: string): boolean {
  return (
    scope.eventId === eventId &&
    typeof window !== 'undefined' &&
    scope.href === window.location.href
  );
}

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
  const [, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<{ scope: RsvpOperation; event: EventView } | null>(
    null,
  );
  const [pending, setPending] = useState<RsvpOperation | null>(null);
  const inFlight = useRef<RsvpOperation | null>(null);
  const confirmedHere = confirmed && sameView(confirmed.scope, event.id) ? confirmed : null;
  const current = confirmedHere?.event ?? event;
  const isPending = pending?.eventId === event.id;
  const optimisticRsvp =
    pending && sameView(pending, event.id) ? pending.status : current.viewerRsvp;

  useEffect(
    () => () => {
      // Ignore responses from an unmounted or replaced event, without dropping another event's action.
      if (inFlight.current?.eventId === event.id) inFlight.current = null;
    },
    [event.id],
  );

  function respond(status: RsvpStatus) {
    if (inFlight.current?.eventId === event.id || current.viewerRsvp === status) return;
    const operation = { eventId: event.id, href: window.location.href, status };
    inFlight.current = operation;
    setPending(operation);
    setError(null);
    startTransition(async () => {
      try {
        const result = await respondToEvent(operation.eventId, operation.status);
        if (inFlight.current !== operation || !sameView(operation, event.id)) return;
        if (
          result.ok &&
          result.event?.id === operation.eventId &&
          result.event.viewerRsvp === operation.status
        ) {
          // A private destination is only rendered from this exact authenticated reply.
          setConfirmed({ scope: operation, event: result.event });
        } else {
          setError(result.error ?? t('events.rsvp.saveError'));
        }
      } catch {
        if (inFlight.current === operation && sameView(operation, event.id)) {
          setError(t('events.rsvp.saveError'));
        }
      } finally {
        // Settle this control on its own receipt, not on unrelated React/route work. Do not release a
        // different operation when an older response arrives, and never retry the submitted answer.
        if (inFlight.current === operation) {
          inFlight.current = null;
          setPending(null);
        }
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
        {isPending
          ? t('events.rsvp.savingAnswer')
          : confirmedHere && !error
            ? t('events.rsvp.saved')
            : ''}
      </p>
    </div>
  );
}
