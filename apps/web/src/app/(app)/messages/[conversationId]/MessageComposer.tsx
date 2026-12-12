'use client';

import { useLayoutEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { sendMessage, startTyping } from '../messaging-actions';
import { AttachmentTray } from '../../AttachmentTray';
import { useAttachments } from '../../useAttachments';
import { setMediaAltText } from '../../media-actions';
import { ACCEPTED_IMAGE_TYPES } from '@/lib/upload-client';
import { VoiceNoteRecorder } from './VoiceNoteRecorder';
import { isMessageSendKey } from './message-send-key';
import { GifPicker } from '../../composer/GifPicker';
import { messageAttachmentSlots } from '@/lib/message-attachments';
import { useAnalytics } from '../../../_analytics/AnalyticsProvider';
import { useConnectivity } from '../../../_connectivity/ConnectivityProvider';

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

export function MessageComposer({
  conversationId,
  voice,
  maxAttachments,
  gifSearch = false,
  gifProvider = null,
}: {
  conversationId: string;
  /** `MetaConfig.attachments` for voice notes. Absent hides recording. */
  voice?: { allowedTypes: string[]; maxSeconds: number; maxBytes: number };
  /** `MetaConfig.attachments.maxPerMessage`: photos and GIFs one message may carry. Absent: one. */
  maxAttachments?: number;
  /** `MetaConfig.capabilities.gifSearch`. False: the GIF dialog offers file upload only. */
  gifSearch?: boolean;
  /** `MetaConfig.gifProvider`, for the provider's required attribution. */
  gifProvider?: string | null;
}) {
  const t = useT();
  const [draft, setDraft] = useState({ body: '', revision: 0 });
  const { body } = draft;
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const visit = useRef(0);
  useLayoutEffect(
    () => () => {
      visit.current += 1;
    },
    [conversationId],
  );
  const lastTypingSentAt = useRef(0);
  const router = useRouter();
  const { track } = useAnalytics();
  const fileRef = useRef<HTMLInputElement>(null);
  const gifFileRef = useRef<HTMLInputElement>(null);
  const [gifOpen, setGifOpen] = useState(false);
  // Photos and GIFs share the server's per-message limit (`AttachmentLimits.maxPerMessage`, `TOO_MANY` past it).
  const slots = messageAttachmentSlots(maxAttachments);
  const photo = useAttachments(slots, { allowGif: true });
  const ready = photo.ready.filter((item): item is typeof item & { assetId: string } =>
    Boolean(item.assetId),
  );
  const attached = ready[0];
  const full = photo.items.length >= slots;
  const uploading = photo.busy;
  // Offline: Send is disabled with the reason beside it, and the typed text stays in the box.
  const { online } = useConnectivity();

  function submit() {
    const trimmed = body.trim();
    if ((trimmed === '' && !attached) || isPending || uploading || photo.failed || !online) {
      return;
    }

    const submittedRevision = draft.revision;
    const submittedVisit = visit.current;
    setError(null);
    startTransition(async () => {
      /*
       * A fresh token per send, used by the server to echo the message back on the realtime frame so a
       * client that *is* reconciling optimistically can match it. `crypto.randomUUID` is available in
       * every browser this app supports and needs no dependency.
       */
      const clientId = crypto.randomUUID();
      // Before the send, so the recipient's first render already has it. A failure is not fatal.
      await Promise.all(
        ready
          .filter((item) => item.alt.trim() !== '')
          .map((item) => setMediaAltText(item.assetId, item.alt)),
      );
      const startedAt = performance.now();
      const result = await sendMessage(conversationId, trimmed, {
        clientId,
        ...(ready.length > 0 ? { mediaAssetIds: ready.map((item) => item.assetId) } : {}),
      });

      if (visit.current !== submittedVisit) return;
      if (result.ok) {
        // The kind and the length, never the message.
        track('message_sent', {
          conversationId,
          kind: ready.length === 0 ? 'TEXT' : ready.length === 1 && ready[0]?.gif ? 'GIF' : 'IMAGE',
          bodyLength: Array.from(trimmed).length,
          hasAttachment: ready.length > 0,
          viaWebsocket: false,
          queuedOffline: false,
          sendMs: Math.round(performance.now() - startedAt),
        });
        // A successful receipt acknowledges the submitted draft, not later edits or attachments.
        setDraft((current) =>
          current.revision === submittedRevision ? { ...current, body: '' } : current,
        );
        photo.forgetSent(ready);
        // The action revalidated server-side; this pulls the new render in without a navigation, so the
        // message appears without the page jumping or losing scroll position.
        router.refresh();
      } else {
        setError(result.error ?? t('messages.sendFailed'));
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
        {t('messages.writeLabel')}
      </label>
      <textarea
        id="message-body"
        ref={inputRef}
        name="body"
        value={body}
        onChange={(event) => {
          const nextBody = event.currentTarget.value;
          setDraft((current) => ({ body: nextBody, revision: current.revision + 1 }));
          if (nextBody !== '') {
            signalTyping();
          }
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onBlur={() => {
          composing.current = false;
        }}
        onKeyDown={(event) => {
          if (isMessageSendKey(event, composing.current)) {
            event.preventDefault();
            submit();
          }
        }}
        rows={2}
        // The server's ceiling. Enforced here so the limit is felt while typing rather than reported
        // as a rejection after the user has written a long message.
        maxLength={4000}
        placeholder={t('messages.writePlaceholder')}
        aria-describedby={error ? 'message-error' : 'message-hint'}
        className="nx-input resize-none"
      />

      <AttachmentTray
        items={photo.items}
        onRemove={photo.remove}
        onRetry={photo.retry}
        onMove={photo.move}
        onAlt={photo.setAlt}
      />

      <div className="flex items-center gap-8">
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPTED_IMAGE_TYPES.join(',')}
          multiple={slots > 1}
          className="sr-only"
          aria-label={t('messages.attachPhoto')}
          onChange={(event) => {
            if (event.target.files) {
              const problems = photo.add(event.target.files);
              setError(problems.length > 0 ? problems.join(' ') : null);
            }
            event.target.value = '';
          }}
        />
        <button
          type="button"
          className="nx-btn-ghost px-8 text-xs"
          onClick={() => fileRef.current?.click()}
          disabled={full}
        >
          {t('onboarding.photo')}
        </button>
        {/* The GIF picker's "Upload a GIF" opens this chooser; a picked provider GIF is imported server-side. */}
        <input
          ref={gifFileRef}
          type="file"
          accept="image/gif"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            if (event.target.files) {
              const problems = photo.add(event.target.files);
              setError(problems.length > 0 ? problems.join(' ') : null);
            }
            event.target.value = '';
          }}
        />
        <button
          type="button"
          className="nx-btn-ghost px-8 text-xs"
          onClick={() => setGifOpen(true)}
          disabled={full}
        >
          {t('composer.addGif')}
        </button>
        {/* A voice note travels alone, so recording is unavailable while a photo is attached. */}
        {voice && voice.allowedTypes.length > 0 ? (
          <VoiceNoteRecorder
            conversationId={conversationId}
            allowedTypes={voice.allowedTypes}
            maxSeconds={voice.maxSeconds}
            maxBytes={voice.maxBytes}
            disabled={photo.items.length > 0 || isPending}
            onSent={() => {
              router.refresh();
              inputRef.current?.focus();
            }}
          />
        ) : null}
        <p id="message-hint" className="text-2xs text-text-subtle">
          {t('messages.enterHint')}
        </p>

        {/*
          The character counter appears only near the limit. Rendering "0 / 4000" under an empty box
          frames a message as a form to fill in, and nobody needs the number until it is nearly a
          constraint.
        */}
        {body.length > 3600 ? (
          <p aria-live="polite" className="text-2xs text-text-muted">
            {t('messages.charsLeft', { count: 4000 - body.length })}
          </p>
        ) : null}

        {online ? null : (
          <span id="message-offline" className="ms-auto text-2xs text-text-muted">
            {t('connectivity.waiting')}
          </span>
        )}
        <button
          type="submit"
          disabled={
            isPending || uploading || photo.failed || !online || (body.trim() === '' && !attached)
          }
          aria-describedby={online ? undefined : 'message-offline'}
          className={`nx-btn-primary px-16 ${online ? 'ms-auto' : ''}`}
        >
          {isPending ? t('common.sending') : uploading ? t('composer.uploading') : t('common.send')}
        </button>
      </div>

      {error ? (
        <p id="message-error" role="alert" className="text-xs text-danger">
          {error} {t('messages.sendFailedHint')}
        </p>
      ) : null}

      <GifPicker
        open={gifOpen}
        onClose={() => {
          setGifOpen(false);
          inputRef.current?.focus();
        }}
        searchEnabled={gifSearch}
        provider={gifProvider}
        onChooseFile={() => gifFileRef.current?.click()}
        onPick={(gif) => {
          // Same room rule as a file: refused with the reason when the message is already full.
          const problem = photo.addProviderGif(gif);
          setError(problem);
        }}
      />
    </form>
  );
}
