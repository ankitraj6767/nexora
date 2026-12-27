'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import {
  checkSentMessage,
  readKeyedMessageReplay,
  retryKeyedMessage,
  sendMessage,
  startTyping,
  type MessageSendOptions,
} from '../messaging-actions';
import { AttachmentTray } from '../../AttachmentTray';
import { useAttachments } from '../../useAttachments';
import { setMediaAltText } from '../../media-actions';
import { ACCEPTED_IMAGE_TYPES } from '@/lib/upload-client';
import { VoiceNoteRecorder } from './VoiceNoteRecorder';
import { DocumentAttachment } from './DocumentAttachment';
import type { DocumentConfig } from '@/lib/message-document-receipt';
import { isMessageSendKey } from './message-send-key';
import { GifPicker } from '../../composer/GifPicker';
import { messageAttachmentSlots } from '@/lib/message-attachments';
import { useAnalytics } from '../../../_analytics/AnalyticsProvider';
import { useConnectivity } from '../../../_connectivity/ConnectivityProvider';
import type { MessageView } from '@/lib/types';
import { useConfirmedMessageProjection } from './ConfirmedMessageProjection';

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
  viewerId,
  conversationId,
  voice,
  document,
  video = false,
  maxAttachments,
  gifSearch = false,
  gifProvider = null,
}: {
  viewerId: string;
  conversationId: string;
  /** `MetaConfig.attachments` for voice notes. Absent hides recording. */
  voice?: { allowedTypes: string[]; maxSeconds: number; maxBytes: number };
  document?: DocumentConfig;
  video?: boolean;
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
  // An unrelated App Router Flight or typing action must not keep a completed send/review busy.
  const [busy, setBusy] = useState(false);
  const documentLock = useRef(false);
  const [documentActive, setDocumentActive] = useState(false);
  const videoLock = useRef(false);
  const [videoActive, setVideoActive] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const visit = useRef(0);
  useLayoutEffect(
    () => () => {
      visit.current += 1;
    },
    [conversationId, viewerId],
  );
  const lastTypingSentAt = useRef(0);
  const router = useRouter();
  const { track } = useAnalytics();
  const projection = useConfirmedMessageProjection();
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

  type Submitted = {
    body: string;
    revision: number;
    visit: number;
    startedAt: number;
    assets: typeof ready;
    options: MessageSendOptions;
  };
  const sending = useRef(false);
  const pendingReceipt = useRef<Submitted | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [replayAvailable, setReplayAvailable] = useState(false);
  const replayRetired = useRef(false);
  const capabilityRead = useRef(0);

  function confirmed(
    submitted: Submitted,
    message: MessageView | undefined,
    measured = true,
    alreadyRead = false,
  ) {
    if (visit.current !== submitted.visit) return;
    const { assets, body: sentBody, revision, startedAt } = submitted;
    if (measured)
      track('message_sent', {
        conversationId,
        kind:
          assets.length === 0 ? 'TEXT' : assets.length === 1 && assets[0]?.gif ? 'GIF' : 'IMAGE',
        bodyLength: Array.from(sentBody).length,
        hasAttachment: assets.length > 0,
        viaWebsocket: false,
        queuedOffline: false,
        sendMs: Math.round(performance.now() - startedAt),
      });
    setDraft((current) => (current.revision === revision ? { ...current, body: '' } : current));
    photo.forgetSent(assets);
    pendingReceipt.current = null;
    capabilityRead.current += 1;
    replayRetired.current = false;
    setUnconfirmed(false);
    setError(null);
    // Text receipt bridges an uncommitted/stale Flight view, never an optimistic message.
    if (!projection.accept(message, submitted.body, submitted.options, alreadyRead))
      router.refresh();
    inputRef.current?.focus();
  }

  function refreshReplayAvailability(submitted: Submitted) {
    const read = ++capabilityRead.current;
    setReplayAvailable(false);
    // Capability discovery is optional/read-only. Do not keep the independent check button
    // disabled while this request waits in Next's action queue.
    void readKeyedMessageReplay(submitted.options.expectedViewerId)
      .catch(() => false)
      .then((enabled) => {
        if (
          capabilityRead.current === read &&
          pendingReceipt.current === submitted &&
          visit.current === submitted.visit &&
          !replayRetired.current
        )
          setReplayAvailable(enabled);
      });
  }

  function rememberUnconfirmed(submitted: Submitted) {
    if (visit.current !== submitted.visit) return;
    pendingReceipt.current = submitted;
    replayRetired.current = false;
    setUnconfirmed(true);
    refreshReplayAvailability(submitted);
  }

  function beginOperation() {
    sending.current = true;
    setBusy(true);
  }

  function endOperation(submitted: Submitted) {
    if (visit.current !== submitted.visit) return;
    sending.current = false;
    setBusy(false);
  }

  function submit() {
    const trimmed = body.trim();
    if (
      (trimmed === '' && !attached) ||
      sending.current ||
      documentLock.current ||
      videoLock.current ||
      pendingReceipt.current ||
      uploading ||
      photo.failed ||
      !online
    )
      return;
    beginOperation();
    const submitted: Submitted = {
      body: trimmed,
      revision: draft.revision,
      visit: visit.current,
      startedAt: performance.now(),
      assets: ready,
      options: {
        expectedViewerId: viewerId,
        clientId: crypto.randomUUID(),
        ...(ready.length > 0 ? { mediaAssetIds: ready.map((item) => item.assetId) } : {}),
      },
    };
    setError(null);
    void (async () => {
      let attemptedWrite = false;
      try {
        await Promise.all(
          submitted.assets
            .filter((item) => item.alt.trim() !== '')
            .map((item) => setMediaAltText(item.assetId, item.alt)),
        );
        attemptedWrite = true;
        const result = await sendMessage(conversationId, submitted.body, submitted.options);
        if (visit.current !== submitted.visit) return;
        if (result.ok) confirmed(submitted, result.message);
        else if (
          result.code === 'MESSAGE_WRITE_UNCONFIRMED' ||
          result.code === 'DRAFT_SCOPE_CHANGED'
        ) {
          rememberUnconfirmed(submitted);
        } else setError(result.error ?? t('messages.sendFailed'));
      } catch {
        if (visit.current === submitted.visit) {
          if (attemptedWrite) {
            rememberUnconfirmed(submitted);
          } else setError(t('messages.sendFailed'));
        }
      } finally {
        endOperation(submitted);
      }
      if (visit.current === submitted.visit) inputRef.current?.focus();
    })();
  }

  function check() {
    const submitted = pendingReceipt.current;
    if (!submitted || sending.current || !online || submitted.visit !== visit.current) return;
    beginOperation();
    void (async () => {
      try {
        const result = await checkSentMessage(conversationId, submitted.body, submitted.options);
        if (result.ok && pendingReceipt.current === submitted)
          confirmed(submitted, result.message, false, true);
        else if (
          !replayRetired.current &&
          pendingReceipt.current === submitted &&
          visit.current === submitted.visit
        )
          refreshReplayAvailability(submitted);
      } catch {
        // Still unknown; leave the draft and attachments intact.
      } finally {
        endOperation(submitted);
      }
    })();
  }

  function retrySame() {
    const submitted = pendingReceipt.current;
    if (
      !submitted ||
      sending.current ||
      !online ||
      !replayAvailable ||
      replayRetired.current ||
      submitted.revision !== draft.revision ||
      submitted.visit !== visit.current
    )
      return;
    beginOperation();
    void (async () => {
      try {
        const result = await retryKeyedMessage(conversationId, submitted.body, submitted.options);
        if (visit.current !== submitted.visit || pendingReceipt.current !== submitted) return;
        if (result.ok) confirmed(submitted, result.message, false);
        else if (
          result.code === 'MESSAGE_REPLAY_CONFLICT' ||
          result.code?.startsWith('DRAFT_SCOPE_')
        ) {
          replayRetired.current = true;
          capabilityRead.current += 1;
          setReplayAvailable(false);
        } else if (result.code === 'MESSAGE_REPLAY_UNAVAILABLE') setReplayAvailable(false);
      } catch {
        // Still unknown. The same immutable key is preserved and no automatic repeat is scheduled.
      } finally {
        endOperation(submitted);
      }
    })();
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

      <fieldset disabled={busy || unconfirmed || documentActive || videoActive} className="min-w-0">
        <AttachmentTray
          items={photo.items}
          onRemove={(id) => {
            if (
              !sending.current &&
              !pendingReceipt.current &&
              !documentLock.current &&
              !videoLock.current
            )
              photo.remove(id);
          }}
          onRetry={(id) => {
            if (
              !sending.current &&
              !pendingReceipt.current &&
              !documentLock.current &&
              !videoLock.current
            )
              photo.retry(id);
          }}
          onMove={(id, delta) => {
            if (
              !sending.current &&
              !pendingReceipt.current &&
              !documentLock.current &&
              !videoLock.current
            )
              photo.move(id, delta);
          }}
          onAlt={(id, alt) => {
            if (
              !sending.current &&
              !pendingReceipt.current &&
              !documentLock.current &&
              !videoLock.current
            )
              photo.setAlt(id, alt);
          }}
        />
      </fieldset>

      <DocumentAttachment
        scope={{ viewerId, conversationId }}
        config={document}
        allowSelection={() => !videoLock.current}
        disabled={
          photo.items.length > 0 || busy || unconfirmed || voiceActive || videoActive || !online
        }
        onActiveChange={(active) => {
          documentLock.current = active;
          setDocumentActive(active);
        }}
      />
      <DocumentAttachment
        mode="video"
        scope={{ viewerId, conversationId }}
        videoEnabled={video}
        allowSelection={() => !documentLock.current}
        disabled={
          photo.items.length > 0 || busy || unconfirmed || voiceActive || documentActive || !online
        }
        onActiveChange={(active) => {
          videoLock.current = active;
          setVideoActive(active);
        }}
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
            if (
              !sending.current &&
              !pendingReceipt.current &&
              !documentLock.current &&
              !videoLock.current &&
              event.target.files
            ) {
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
          disabled={full || busy || unconfirmed || documentActive || videoActive}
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
            if (
              !sending.current &&
              !pendingReceipt.current &&
              !documentLock.current &&
              !videoLock.current &&
              event.target.files
            ) {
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
          disabled={full || busy || unconfirmed || documentActive || videoActive}
        >
          {t('composer.addGif')}
        </button>
        {/* A voice note travels alone, so recording is unavailable while a photo is attached. */}
        {voice && voice.allowedTypes.length > 0 ? (
          <VoiceNoteRecorder
            viewerId={viewerId}
            conversationId={conversationId}
            allowedTypes={voice.allowedTypes}
            maxSeconds={voice.maxSeconds}
            maxBytes={voice.maxBytes}
            onActiveChange={setVoiceActive}
            disabled={
              photo.items.length > 0 || busy || unconfirmed || documentActive || videoActive
            }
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
            busy ||
            unconfirmed ||
            documentActive ||
            videoActive ||
            uploading ||
            photo.failed ||
            !online ||
            (body.trim() === '' && !attached)
          }
          aria-describedby={online ? undefined : 'message-offline'}
          className={`nx-btn-primary px-16 ${online ? 'ms-auto' : ''}`}
        >
          {busy && !unconfirmed
            ? t('common.sending')
            : uploading
              ? t('composer.uploading')
              : t('common.send')}
        </button>
      </div>

      {unconfirmed ? (
        <div role="alert" className="space-y-4 text-xs text-text">
          <p>{t('messages.messageWriteUnconfirmed')}</p>
          <button
            type="button"
            onClick={check}
            disabled={busy || !online}
            className="nx-btn-secondary"
          >
            {t('messages.checkSentMessage')}
          </button>
          {replayAvailable &&
          !replayRetired.current &&
          pendingReceipt.current?.revision === draft.revision ? (
            <button
              type="button"
              onClick={retrySame}
              disabled={busy || !online}
              className="nx-btn-secondary"
            >
              {t('messages.retrySameMessage')}
            </button>
          ) : null}
        </div>
      ) : null}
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
          if (
            sending.current ||
            pendingReceipt.current ||
            documentLock.current ||
            videoLock.current
          )
            return;
          const problem = photo.addProviderGif(gif);
          setError(problem);
        }}
      />
    </form>
  );
}
