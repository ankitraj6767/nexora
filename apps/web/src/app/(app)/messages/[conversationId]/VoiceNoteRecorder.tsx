'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { putToStorage } from '@/lib/upload-client';
import { completeUpload, discardMedia, requestUploadTicket } from '../../media-actions';
import { sendMessage } from '../messaging-actions';
import { useAnalytics } from '../../../_analytics/AnalyticsProvider';

/**
 * Recording and sending a voice note.
 *
 * <h2>The same upload path as a photo</h2>
 * `POST /media/tickets` accepts the audio types `GET /meta/config` lists under `attachments.allowedAudioTypes`
 * (the media module classifies them as `AUDIO` and verifies the bytes before promoting them), the browser PUTs
 * the recording straight to storage, `…/complete` finishes it, and the message is an ordinary send carrying the
 * asset. The message's kind (`AUDIO`) is derived by the server from the asset, never claimed by this client.
 *
 * <h2>Only offered where it can work</h2>
 * The button renders only when the browser has `MediaRecorder` *and* can record one of the server's allowed
 * types — Chrome and Firefox record `audio/webm`, Safari `audio/mp4`. The recording is labelled with the bare
 * type (no codec parameter), which is what the server's allow-list and magic-byte check expect.
 *
 * <h2>Nothing is lost on failure</h2>
 * A failed upload or send keeps the recording, with a retry. Recording stops by itself at the server's
 * `maxAudioSeconds`. The microphone is released as soon as recording stops, and on unmount.
 */
type Phase = 'idle' | 'starting' | 'recording' | 'recorded' | 'sending';

const CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/ogg',
  'audio/mp4',
  'audio/aac',
  'audio/mpeg',
];

function pickType(allowed: string[]): { recorder: string; base: string } | null {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return null;
  }
  for (const candidate of CANDIDATES) {
    const base = candidate.split(';')[0] ?? candidate;
    if (allowed.includes(base) && MediaRecorder.isTypeSupported(candidate)) {
      return { recorder: candidate, base };
    }
  }
  return null;
}

export function VoiceNoteRecorder({
  conversationId,
  allowedTypes,
  maxSeconds,
  maxBytes,
  disabled,
  onSent,
}: {
  conversationId: string;
  allowedTypes: string[];
  maxSeconds: number;
  maxBytes: number;
  disabled: boolean;
  onSent: () => void;
}) {
  const t = useT();
  const { track } = useAnalytics();
  const [type, setType] = useState<{ recorder: string; base: string } | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [recording, setRecording] = useState<{ blob: Blob; url: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const pendingStart = useRef<symbol | null>(null);
  const disabledRef = useRef(disabled);

  useLayoutEffect(() => {
    disabledRef.current = disabled;
  }, [disabled]);

  // Capability is a browser fact, so it is read after mount: the server render cannot know it.
  useEffect(() => {
    setType(
      // `mediaDevices` is absent outside a secure context (plain http), which the DOM types do not model.
      typeof navigator !== 'undefined' && 'mediaDevices' in navigator && navigator.mediaDevices
        ? pickType(allowedTypes)
        : null,
    );
  }, [allowedTypes]);

  const release = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const abortRecording = useCallback(() => {
    const recorder = recorderRef.current;
    recorderRef.current = null;
    release();
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }, [release]);

  useLayoutEffect(
    () => () => {
      pendingStart.current = null;
      abortRecording();
    },
    [abortRecording],
  );

  useEffect(
    () => () => {
      if (recording) {
        URL.revokeObjectURL(recording.url);
      }
    },
    [recording],
  );

  const stop = useCallback(() => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    release();
  }, [release]);

  async function start() {
    if (!type || disabledRef.current || pendingStart.current !== null) return;

    const attempt = Symbol();
    pendingStart.current = attempt;
    setPhase('starting');
    setError(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (pendingStart.current !== attempt) return;
      pendingStart.current = null;
      setPhase('idle');
      setError(t('messages.voiceMicDenied'));
      return;
    }

    // The permission prompt can outlive the recorder or a control that becomes disabled.
    if (pendingStart.current !== attempt || disabledRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      if (pendingStart.current === attempt) {
        pendingStart.current = null;
        setPhase('idle');
      }
      return;
    }
    pendingStart.current = null;
    streamRef.current = stream;
    try {
      const recorder = new MediaRecorder(stream, { mimeType: type.recorder });
      const chunks: Blob[] = [];
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (recorderRef.current === recorder && event.data.size > 0) chunks.push(event.data);
      };
      recorder.onstop = () => {
        if (recorderRef.current !== recorder) return;
        recorderRef.current = null;
        release();
        const blob = new Blob(chunks, { type: type.base });
        if (blob.size === 0) {
          setPhase('idle');
          setError(t('messages.voiceEmpty'));
          return;
        }
        setRecording({ blob, url: URL.createObjectURL(blob) });
        setPhase('recorded');
      };
      recorder.start(1000);
    } catch {
      abortRecording();
      setPhase('idle');
      setError(t('messages.voiceStartFailed'));
      return;
    }

    setElapsed(0);
    setPhase('recording');
    const startedAt = Date.now();
    timerRef.current = window.setInterval(() => {
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      setElapsed(seconds);
      if (seconds >= maxSeconds) {
        stop();
      }
    }, 250);
  }

  function discard() {
    setRecording(null);
    setError(null);
    setPhase('idle');
  }

  async function send() {
    if (!recording || !type) {
      return;
    }
    if (recording.blob.size > maxBytes) {
      setError(t('messages.voiceTooLarge'));
      return;
    }
    setError(null);
    setPhase('sending');
    const issued = await requestUploadTicket(type.base, recording.blob.size);
    if (!issued.ok || !issued.ticket) {
      setError(issued.error ?? t('messages.voiceSendFailed'));
      setPhase('recorded');
      return;
    }
    const { ticket } = issued;
    try {
      await putToStorage(ticket.url, ticket.method, ticket.headers, recording.blob, () => {})
        .promise;
    } catch (caught) {
      void discardMedia(ticket.assetId);
      setError(caught instanceof Error ? caught.message : t('messages.voiceSendFailed'));
      setPhase('recorded');
      return;
    }
    const completed = await completeUpload(ticket.assetId);
    if (!completed.ok) {
      setError(completed.error ?? t('messages.voiceSendFailed'));
      setPhase('recorded');
      return;
    }
    const startedAt = performance.now();
    const sent = await sendMessage(conversationId, '', {
      mediaAssetId: ticket.assetId,
      clientId: crypto.randomUUID(),
    });
    if (!sent.ok) {
      setError(sent.error ?? t('messages.voiceSendFailed'));
      setPhase('recorded');
      return;
    }
    track('message_sent', {
      conversationId,
      kind: 'VOICE',
      bodyLength: 0,
      hasAttachment: true,
      viaWebsocket: false,
      queuedOffline: false,
      sendMs: Math.round(performance.now() - startedAt),
    });
    setRecording(null);
    setPhase('idle');
    onSent();
  }

  if (!type) {
    return null;
  }

  const clock = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}`;

  return (
    <div className="flex flex-wrap items-center gap-8">
      {phase === 'idle' || phase === 'starting' ? (
        <button
          type="button"
          onClick={() => void start()}
          disabled={disabled || phase === 'starting'}
          aria-busy={phase === 'starting'}
          className="nx-btn-ghost px-8 text-xs"
        >
          <span aria-hidden="true">🎙 </span>
          {t('messages.voiceRecord')}
        </button>
      ) : null}

      {phase === 'recording' ? (
        <>
          <span className="flex items-center gap-4 text-xs text-danger" aria-live="polite">
            <span aria-hidden="true" className="size-8 animate-pulse rounded-full bg-danger" />
            {t('messages.voiceRecording', { time: clock })}
          </span>
          <button type="button" onClick={stop} className="nx-btn-secondary px-12 text-xs">
            {t('messages.voiceStop')}
          </button>
        </>
      ) : null}

      {(phase === 'recorded' || phase === 'sending') && recording ? (
        <>
          {/* A preview of the user's own recording; there is nothing to caption. */}
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <audio
            controls
            src={recording.url}
            aria-label={t('messages.voicePreview')}
            className="h-32 w-[200px] max-w-full"
          />
          <button
            type="button"
            onClick={() => void send()}
            disabled={phase === 'sending'}
            className="nx-btn-primary px-12 text-xs"
          >
            <span aria-live="polite">
              {phase === 'sending' ? t('common.sending') : t('messages.voiceSend')}
            </span>
          </button>
          <button
            type="button"
            onClick={discard}
            disabled={phase === 'sending'}
            className="nx-btn-ghost px-12 text-xs"
          >
            {t('messages.voiceDiscard')}
          </button>
        </>
      ) : null}

      {error ? (
        <p role="alert" className="w-full text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
