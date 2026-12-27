'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { putToStorage, type UploadHandle } from '@/lib/upload-client';
import {
  checkedDocumentConfig,
  documentSelectionAllowed,
  type DocumentConfig,
  type DocumentAsset,
  type DocumentAttempt,
  type DocumentStatus,
  type DocumentScope,
} from '@/lib/message-document-receipt';
import {
  beginDocumentUpload,
  completeDocumentUpload,
  readDocumentStatus,
  sendDocumentMessage,
  checkSentDocument,
} from './document-actions';
import { videoAttachmentConfig } from '@/lib/message-video-receipt';
import {
  beginVideoUpload,
  completeVideoUpload,
  readVideoStatus,
  sendVideoMessage,
  checkSentVideo,
} from './video-actions';
const documentCopy = {
  choose: 'messages.documentChoose',
  selected: 'messages.documentSelected',
  separate: 'messages.documentSeparate',
  prepare: 'messages.documentPrepare',
  uploadProgress: 'messages.documentUploadProgress',
  checkStatus: 'messages.documentCheckStatus',
  finishUpload: 'messages.documentFinishUpload',
  ready: 'messages.documentReady',
  rejected: 'messages.documentRejected',
  send: 'messages.documentSend',
  checkSent: 'messages.documentCheckSent',
  removeSelection: 'messages.documentRemoveSelection',
  invalid: 'messages.documentInvalid',
  prepareUnconfirmed: 'messages.documentPrepareUnconfirmed',
  uploadUnconfirmed: 'messages.documentUploadUnconfirmed',
  sendFailed: 'messages.documentSendFailed',
  sendUnconfirmed: 'messages.documentSendUnconfirmed',
  sent: 'messages.documentSent',
  reviewConversation: 'messages.documentReviewConversation',
  processing: 'messages.documentProcessing',
} as const;
const videoCopy = {
  choose: 'messages.videoChoose',
  selected: 'messages.videoSelected',
  separate: 'messages.videoSeparate',
  prepare: 'messages.videoPrepare',
  uploadProgress: 'messages.videoUploadProgress',
  checkStatus: 'messages.videoCheckStatus',
  finishUpload: 'messages.videoFinishUpload',
  ready: 'messages.videoReady',
  rejected: 'messages.videoRejected',
  send: 'messages.videoSend',
  checkSent: 'messages.videoCheckSent',
  removeSelection: 'messages.videoRemoveSelection',
  invalid: 'messages.videoInvalid',
  prepareUnconfirmed: 'messages.videoPrepareUnconfirmed',
  uploadUnconfirmed: 'messages.videoUploadUnconfirmed',
  sendFailed: 'messages.videoSendFailed',
  sendUnconfirmed: 'messages.videoSendUnconfirmed',
  sent: 'messages.videoSent',
  reviewConversation: 'messages.videoReviewConversation',
  processing: 'messages.videoProcessing',
} as const;

/** Shared standalone file controls; each mode has its own exact native capability and receipt actions. */
type Phase =
  | 'selected'
  | 'preparing'
  | 'processing'
  | 'ready'
  | 'uploadUnknown'
  | 'failed'
  | 'sendUnknown';
type Draft = {
  id: string;
  file: File;
  phase: Phase;
  assetId?: string;
  putConfirmed: boolean;
  clientId?: string;
};
export function DocumentAttachment({
  scope,
  config: rawConfig,
  mode = 'document',
  videoEnabled,
  allowSelection,
  disabled,
  onActiveChange,
}: {
  scope: DocumentScope;
  config?: DocumentConfig;
  mode?: 'document' | 'video';
  videoEnabled?: boolean;
  allowSelection?: () => boolean;
  disabled: boolean;
  onActiveChange: (active: boolean) => void;
}) {
  const t = useT(),
    actor = useReactionViewer(),
    config =
      mode === 'video' ? videoAttachmentConfig(videoEnabled) : checkedDocumentConfig(rawConfig),
    copy = mode === 'video' ? videoCopy : documentCopy,
    actions =
      mode === 'video'
        ? {
            begin: beginVideoUpload,
            complete: completeVideoUpload,
            read: readVideoStatus,
            send: sendVideoMessage,
            check: checkSentVideo,
          }
        : {
            begin: beginDocumentUpload,
            complete: completeDocumentUpload,
            read: readDocumentStatus,
            send: sendDocumentMessage,
            check: checkSentDocument,
          },
    initial = useRef(JSON.stringify([scope, mode])),
    retired = useRef(false),
    mounted = useRef(false),
    operation = useRef(false),
    current = useRef<Draft | null>(null),
    upload = useRef<UploadHandle | null>(null),
    activeChange = useRef(onActiveChange),
    input = useRef<HTMLInputElement>(null);
  activeChange.current = onActiveChange;
  if (actor !== scope.viewerId || initial.current !== JSON.stringify([scope, mode]))
    retired.current = true;
  const [ready, setReady] = useState(false),
    [draft, setDraft] = useState<Draft | null>(null),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(0),
    [error, setError] = useState<string | null>(null),
    [sent, setSent] = useState(false);
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
      upload.current?.abort();
      upload.current = null;
      activeChange.current(false);
    };
  }, []);
  useEffect(() => {
    if (retired.current) {
      upload.current?.abort();
      upload.current = null;
    }
  }, [actor, scope.viewerId, scope.conversationId, mode]);
  const alive = (snapshot: Draft) =>
    mounted.current && !retired.current && current.current?.id === snapshot.id;
  const publish = (next: Draft | null) => {
    current.current = next;
    setDraft(next);
    activeChange.current(next !== null);
  };
  const assetOf = (snapshot: Draft): DocumentAsset | null =>
    snapshot.assetId
      ? { assetId: snapshot.assetId, contentType: snapshot.file.type, byteSize: snapshot.file.size }
      : null;
  const begin = (snapshot: Draft) => {
    if (disabled || !ready || operation.current || !alive(snapshot)) return false;
    operation.current = true;
    setBusy(true);
    setError(null);
    return true;
  };
  const end = () => {
    operation.current = false;
    if (mounted.current && !retired.current) setBusy(false);
  };
  const apply = (snapshot: Draft, status: DocumentStatus) => {
    if (!alive(snapshot)) return;
    const phase: Phase =
      status === 'READY'
        ? 'ready'
        : status === 'FAILED' || status === 'REJECTED'
          ? 'failed'
          : status === 'PENDING'
            ? 'uploadUnknown'
            : 'processing';
    publish({ ...snapshot, phase });
  };
  const prepare = async (snapshot: Draft) => {
    if (
      snapshot.phase !== 'selected' ||
      snapshot.assetId ||
      !config ||
      !documentSelectionAllowed(
        { contentType: snapshot.file.type, byteSize: snapshot.file.size },
        config,
      ) ||
      !begin(snapshot)
    )
      return;
    let working = { ...snapshot, phase: 'preparing' as Phase };
    publish(working);
    setProgress(0);
    try {
      const result = await actions.begin(scope, {
        contentType: snapshot.file.type,
        byteSize: snapshot.file.size,
      });
      if (!alive(snapshot)) return;
      if (!result.ok) {
        publish(snapshot);
        setError(t(copy.prepareUnconfirmed));
        return;
      }
      working = { ...working, assetId: result.ticket.assetId };
      publish(working);
      const handle = putToStorage(
        result.ticket.url,
        result.ticket.method,
        result.ticket.headers,
        snapshot.file,
        (value) => {
          if (alive(snapshot)) setProgress(Math.max(0, Math.min(1, value)));
        },
      );
      upload.current = handle;
      await handle.promise;
      upload.current = null;
      if (!alive(snapshot)) return;
      working = { ...working, putConfirmed: true };
      publish(working);
      const asset = assetOf(working);
      if (!asset) throw Error('missing asset');
      const completion = await actions.complete(scope, asset);
      if (!alive(snapshot)) return;
      if (completion.ok) apply(working, completion.status);
      else {
        publish({ ...working, phase: 'uploadUnknown' });
        setError(t(copy.uploadUnconfirmed));
      }
    } catch {
      if (alive(snapshot)) {
        publish({ ...working, phase: working.assetId ? 'uploadUnknown' : 'selected' });
        setError(t(copy.uploadUnconfirmed));
      }
    } finally {
      upload.current = null;
      end();
    }
  };
  const check = async (snapshot: Draft, finish = false) => {
    const asset = assetOf(snapshot);
    if (
      !asset ||
      snapshot.clientId ||
      !['processing', 'uploadUnknown'].includes(snapshot.phase) ||
      (finish && !snapshot.putConfirmed) ||
      !begin(snapshot)
    )
      return;
    try {
      const result = finish
        ? await actions.complete(scope, asset)
        : await actions.read(scope, asset);
      if (!alive(snapshot)) return;
      if (result.ok) apply(snapshot, result.status);
      else setError(t(copy.uploadUnconfirmed));
    } catch {
      if (alive(snapshot)) setError(t(copy.uploadUnconfirmed));
    } finally {
      end();
    }
  };
  const confirmSent = (snapshot: Draft) => {
    if (!alive(snapshot)) return;
    publish(null);
    setSent(true);
    setError(null);
    setProgress(0);
  };
  const send = async (snapshot: Draft) => {
    const asset = assetOf(snapshot);
    if (!asset || snapshot.phase !== 'ready' || snapshot.clientId || !begin(snapshot)) return;
    const clientId = crypto.randomUUID(),
      attempt: DocumentAttempt = { ...asset, clientId },
      frozen = { ...snapshot, clientId };
    publish(frozen);
    try {
      const result = await actions.send(scope, attempt);
      if (!alive(snapshot)) return;
      if (result.ok) confirmSent(frozen);
      else if (result.unconfirmed) {
        publish({ ...frozen, phase: 'sendUnknown' });
        setError(t(copy.sendUnconfirmed));
      } else {
        publish(snapshot);
        setError(result.error ?? t(copy.sendFailed));
      }
    } catch {
      if (alive(snapshot)) {
        publish({ ...frozen, phase: 'sendUnknown' });
        setError(t(copy.sendUnconfirmed));
      }
    } finally {
      end();
    }
  };
  const checkSend = async (snapshot: Draft) => {
    const asset = assetOf(snapshot);
    if (!asset || snapshot.phase !== 'sendUnknown' || !snapshot.clientId || !begin(snapshot))
      return;
    try {
      const result = await actions.check(scope, { ...asset, clientId: snapshot.clientId });
      if (!alive(snapshot)) return;
      if (result.ok) confirmSent(snapshot);
      else setError(t(copy.sendUnconfirmed));
    } catch {
      if (alive(snapshot)) setError(t(copy.sendUnconfirmed));
    } finally {
      end();
    }
  };
  if (retired.current || (!config && !draft && !sent)) return null;
  const blocked = disabled || !ready || busy;
  const review = (
    <a
      href={`/messages/${scope.conversationId}`}
      target="_blank"
      rel="noopener noreferrer"
      className="nx-btn-secondary px-8 text-xs"
    >
      {t(copy.reviewConversation)}
    </a>
  );
  return (
    <div className="space-y-8 min-w-0">
      <input
        type="file"
        ref={input}
        className="sr-only"
        aria-label={t(copy.choose)}
        accept={config?.allowedTypes.join(',') ?? ''}
        disabled={blocked || !!draft || !config}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file || blocked || current.current || !config || allowSelection?.() === false)
            return;
          setSent(false);
          setError(null);
          if (!documentSelectionAllowed({ contentType: file.type, byteSize: file.size }, config)) {
            setError(t(copy.invalid));
            return;
          }
          publish({ id: crypto.randomUUID(), file, phase: 'selected', putConfirmed: false });
        }}
      />
      {draft ? (
        <section
          aria-label={t(copy.selected)}
          className="rounded-md border border-border p-8 space-y-8"
        >
          <p className="truncate text-sm text-text" title={draft.file.name}>
            {draft.file.name}
          </p>
          <p className="text-xs text-text-muted">{t(copy.separate)}</p>
          {draft.phase === 'preparing' ? (
            <progress
              className="w-full"
              max={1}
              value={progress}
              aria-label={t(copy.uploadProgress)}
            />
          ) : null}
          {draft.phase === 'processing' ? (
            <p role="status" className="text-xs text-text-muted">
              {t(copy.processing)}
            </p>
          ) : draft.phase === 'ready' ? (
            <p role="status" className="text-xs text-text-muted">
              {t(copy.ready)}
            </p>
          ) : draft.phase === 'failed' ? (
            <p role="alert" className="text-xs text-danger">
              {t(copy.rejected)}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-8">
            {draft.phase === 'selected' ? (
              <button
                type="button"
                className="nx-btn-secondary px-8 text-xs"
                disabled={blocked || !config}
                onClick={() => {
                  void prepare(draft);
                }}
              >
                {t(copy.prepare)}
              </button>
            ) : null}
            {draft.phase === 'processing' || draft.phase === 'uploadUnknown' ? (
              <button
                type="button"
                className="nx-btn-secondary px-8 text-xs"
                disabled={blocked}
                onClick={() => {
                  void check(draft);
                }}
              >
                {t(copy.checkStatus)}
              </button>
            ) : null}
            {draft.phase === 'uploadUnknown' && draft.putConfirmed ? (
              <button
                type="button"
                className="nx-btn-secondary px-8 text-xs"
                disabled={blocked}
                onClick={() => {
                  void check(draft, true);
                }}
              >
                {t(copy.finishUpload)}
              </button>
            ) : null}
            {draft.phase === 'ready' ? (
              <button
                type="button"
                className="nx-btn-primary px-8 text-xs"
                disabled={blocked || !config}
                onClick={() => {
                  void send(draft);
                }}
              >
                {t(copy.send)}
              </button>
            ) : null}
            {draft.phase === 'sendUnknown' ? (
              <>
                <button
                  type="button"
                  className="nx-btn-secondary px-8 text-xs"
                  disabled={blocked}
                  onClick={() => {
                    void checkSend(draft);
                  }}
                >
                  {t(copy.checkSent)}
                </button>
                {review}
              </>
            ) : (
              <button
                type="button"
                className="nx-btn-ghost px-8 text-xs"
                disabled={busy}
                onClick={() => {
                  if (!operation.current && !current.current?.clientId) {
                    publish(null);
                    setError(null);
                    setProgress(0);
                  }
                }}
              >
                {t(copy.removeSelection)}
              </button>
            )}
          </div>
        </section>
      ) : (
        <>
          <button
            type="button"
            className="nx-btn-ghost px-8 text-xs"
            disabled={blocked || !config}
            onClick={() => input.current?.click()}
          >
            {t(copy.choose)}
          </button>
          {sent ? (
            <div role="status" className="space-y-4 text-xs text-text">
              <p>{t(copy.sent)}</p>
              {review}
            </div>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
