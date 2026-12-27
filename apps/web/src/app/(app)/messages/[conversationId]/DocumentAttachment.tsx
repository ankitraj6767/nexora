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
  disabled,
  onActiveChange,
}: {
  scope: DocumentScope;
  config?: DocumentConfig;
  disabled: boolean;
  onActiveChange: (active: boolean) => void;
}) {
  const t = useT(),
    actor = useReactionViewer(),
    config = checkedDocumentConfig(rawConfig),
    initial = useRef(JSON.stringify(scope)),
    retired = useRef(false),
    mounted = useRef(false),
    operation = useRef(false),
    current = useRef<Draft | null>(null),
    upload = useRef<UploadHandle | null>(null),
    activeChange = useRef(onActiveChange),
    input = useRef<HTMLInputElement>(null);
  activeChange.current = onActiveChange;
  if (actor !== scope.viewerId || initial.current !== JSON.stringify(scope)) retired.current = true;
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
  }, [actor, scope.viewerId, scope.conversationId]);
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
      const result = await beginDocumentUpload(scope, {
        contentType: snapshot.file.type,
        byteSize: snapshot.file.size,
      });
      if (!alive(snapshot)) return;
      if (!result.ok) {
        publish(snapshot);
        setError(t('messages.documentPrepareUnconfirmed'));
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
      const completion = await completeDocumentUpload(scope, asset);
      if (!alive(snapshot)) return;
      if (completion.ok) apply(working, completion.status);
      else {
        publish({ ...working, phase: 'uploadUnknown' });
        setError(t('messages.documentUploadUnconfirmed'));
      }
    } catch {
      if (alive(snapshot)) {
        publish({ ...working, phase: working.assetId ? 'uploadUnknown' : 'selected' });
        setError(t('messages.documentUploadUnconfirmed'));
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
        ? await completeDocumentUpload(scope, asset)
        : await readDocumentStatus(scope, asset);
      if (!alive(snapshot)) return;
      if (result.ok) apply(snapshot, result.status);
      else setError(t('messages.documentUploadUnconfirmed'));
    } catch {
      if (alive(snapshot)) setError(t('messages.documentUploadUnconfirmed'));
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
      const result = await sendDocumentMessage(scope, attempt);
      if (!alive(snapshot)) return;
      if (result.ok) confirmSent(frozen);
      else if (result.unconfirmed) {
        publish({ ...frozen, phase: 'sendUnknown' });
        setError(t('messages.documentSendUnconfirmed'));
      } else {
        publish(snapshot);
        setError(result.error ?? t('messages.documentSendFailed'));
      }
    } catch {
      if (alive(snapshot)) {
        publish({ ...frozen, phase: 'sendUnknown' });
        setError(t('messages.documentSendUnconfirmed'));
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
      const result = await checkSentDocument(scope, { ...asset, clientId: snapshot.clientId });
      if (!alive(snapshot)) return;
      if (result.ok) confirmSent(snapshot);
      else setError(t('messages.documentSendUnconfirmed'));
    } catch {
      if (alive(snapshot)) setError(t('messages.documentSendUnconfirmed'));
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
      {t('messages.documentReviewConversation')}
    </a>
  );
  return (
    <div className="space-y-8 min-w-0">
      <input
        type="file"
        ref={input}
        className="sr-only"
        aria-label={t('messages.documentChoose')}
        accept={config?.allowedTypes.join(',') ?? ''}
        disabled={blocked || !!draft || !config}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file || blocked || current.current || !config) return;
          setSent(false);
          setError(null);
          if (!documentSelectionAllowed({ contentType: file.type, byteSize: file.size }, config)) {
            setError(t('messages.documentInvalid'));
            return;
          }
          publish({ id: crypto.randomUUID(), file, phase: 'selected', putConfirmed: false });
        }}
      />
      {draft ? (
        <section
          aria-label={t('messages.documentSelected')}
          className="rounded-md border border-border p-8 space-y-8"
        >
          <p className="truncate text-sm text-text" title={draft.file.name}>
            {draft.file.name}
          </p>
          <p className="text-xs text-text-muted">{t('messages.documentSeparate')}</p>
          {draft.phase === 'preparing' ? (
            <progress
              className="w-full"
              max={1}
              value={progress}
              aria-label={t('messages.documentUploadProgress')}
            />
          ) : null}
          {draft.phase === 'processing' ? (
            <p role="status" className="text-xs text-text-muted">
              {t('messages.documentProcessing')}
            </p>
          ) : draft.phase === 'ready' ? (
            <p role="status" className="text-xs text-text-muted">
              {t('messages.documentReady')}
            </p>
          ) : draft.phase === 'failed' ? (
            <p role="alert" className="text-xs text-danger">
              {t('messages.documentRejected')}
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
                {t('messages.documentPrepare')}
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
                {t('messages.documentCheckStatus')}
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
                {t('messages.documentFinishUpload')}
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
                {t('messages.documentSend')}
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
                  {t('messages.documentCheckSent')}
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
                {t('messages.documentRemoveSelection')}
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
            {t('messages.documentChoose')}
          </button>
          {sent ? (
            <div role="status" className="space-y-4 text-xs text-text">
              <p>{t('messages.documentSent')}</p>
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
