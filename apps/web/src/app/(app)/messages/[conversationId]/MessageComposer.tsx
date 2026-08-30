'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { sendMessage, startTyping } from '../messaging-actions';

/**
 * The message input.
 *
 * <h2>Why the failure path keeps the text</h2>
 * The box is cleared only after the server confirms. Clearing on submit feels faster and is the wrong
 * trade here: a rate limit, a block applied mid-conversation, or a dropped connection would silently
 * destroy something the user wrote, and there is no draft store to recover it from. Brief §45 — do not
 * silently lose user-created content — and this is the cheapest possible place to honour it.
 *
 * On failure the text stays, the error is announced, and the input keeps focus so retrying is one key
 * away.
 *
 * <h2>Why not optimistic</h2>
 * The obvious improvement is to render the bubble immediately and reconcile against the server's id
 * using `clientId`, which the API echoes back for exactly that purpose. That needs this component and
 * the server-rendered list to share state, plus reconciliation to drop the local copy once the real
 * message arrives — and when that reconciliation is wrong the message either appears twice or lingers
 * forever as a ghost. The send is a single fast round trip and the button reports its own progress, so
 * the honest version is not noticeably worse. `clientId` is still sent, so the server-side half of
 * reconciliation is in place if this is ever revisited.
 *
 * <h2>Enter to send</h2>
 * Enter sends, Shift+Enter breaks the line. That is the convention every messaging product uses, so
 * doing the opposite would be a surprise — but it does mean the textarea needs an explicit submit
 * button as well, because a keyboard user who cannot press Enter (or a screen-reader user in forms
 * mode) has no other way to send.
 */

/** How long to wait after a keystroke before telling the server the user is typing. */
const TYPING_THROTTLE_MS = 3000;

export function MessageComposer({ conversationId }: { conversationId: string }) {
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastTypingSentAt = useRef(0);
  const router = useRouter();

  function submit() {
    const trimmed = body.trim();
    if (trimmed === '' || isPending) {
      return;
    }

    setError(null);
    startTransition(async () => {
      /*
       * A fresh token per send, used by the server to echo the message back on the realtime frame so a
       * client that *is* reconciling optimistically can match it. `crypto.randomUUID` is available in
       * every browser this app supports and needs no dependency.
       */
      const clientId = crypto.randomUUID();
      const result = await sendMessage(conversationId, trimmed, { clientId });

      if (result.ok) {
        setBody('');
        // The action revalidated server-side; this pulls the new render in without a navigation, so the
        // message appears without the page jumping or losing scroll position.
        router.refresh();
      } else {
        setError(result.error ?? 'We could not send that message.');
      }
      inputRef.current?.focus();
    });
  }

  /**
   * Tells the server the user is typing, at most once every few seconds.
   *
   * Throttled rather than debounced, and the difference matters: debouncing would fire after the user
   * *stops*, which is the opposite of what a typing indicator means. The server expires the signal on
   * its own after a few seconds, so re-sending periodically while typing continues is what keeps it
   * alive — and there is deliberately no "stopped typing" call, because the expiry already covers it
   * and a client that crashes mid-sentence would otherwise leave the indicator on forever.
   */
  function signalTyping() {
    const now = Date.now();
    if (now - lastTypingSentAt.current < TYPING_THROTTLE_MS) {
      return;
    }
    lastTypingSentAt.current = now;
    // Deliberately not awaited and not wrapped in a transition. A typing indicator must never delay a
    // keystroke, and the action already swallows its own failures.
    void startTyping(conversationId);
  }

  return (
    <form
      // A real form, so Enter-to-submit and the mobile keyboard's "send" key both work without any
      // key handling of their own.
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="nx-card sticky bottom-0 space-y-8 p-12"
    >
      <label htmlFor="message-body" className="sr-only">
        Write a message
      </label>
      <textarea
        id="message-body"
        ref={inputRef}
        name="body"
        value={body}
        onChange={(event) => {
          setBody(event.target.value);
          if (event.target.value !== '') {
            signalTyping();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            submit();
          }
        }}
        rows={2}
        // The server's ceiling. Enforced here so the limit is felt while typing rather than reported
        // as a rejection after the user has written a long message.
        maxLength={4000}
        placeholder="Write a message…"
        aria-describedby={error ? 'message-error' : 'message-hint'}
        className="nx-input resize-none"
      />

      <div className="flex items-center gap-8">
        <p id="message-hint" className="text-2xs text-text-subtle">
          Enter to send, Shift+Enter for a new line.
        </p>

        {/*
          The character counter appears only near the limit. Rendering "0 / 4000" under an empty box
          frames a message as a form to fill in, and nobody needs the number until it is nearly a
          constraint.
        */}
        {body.length > 3600 ? (
          <p aria-live="polite" className="text-2xs text-text-muted">
            {4000 - body.length} left
          </p>
        ) : null}

        <button
          type="submit"
          disabled={isPending || body.trim() === ''}
          className="nx-btn-primary ml-auto px-16"
        >
          {isPending ? 'Sending…' : 'Send'}
        </button>
      </div>

      {error ? (
        <p id="message-error" role="alert" className="text-xs text-danger">
          {error} Your message is still here — try sending it again.
        </p>
      ) : null}
    </form>
  );
}
