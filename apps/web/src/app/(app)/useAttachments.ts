'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isVideoFile,
  putToStorage,
  precheck,
  UploadAborted,
  type UploadHandle,
} from '@/lib/upload-client';
import { useT } from '@/i18n/client';
import {
  completeUpload,
  discardMedia,
  importGif,
  requestUploadTicket,
  type UploadOwnerScope,
} from './media-actions';
import { verifyCurrentStepUpScope } from './settings/security/step-up-actions';

export type AttachmentState = 'uploading' | 'finishing' | 'done' | 'failed';

export interface Attachment {
  localId: string;
  /** The chosen file. Absent for a GIF picked from the search provider, which the server fetches itself. */
  file?: File;
  /**
   * An object URL for the preview — local only, never sent anywhere — or, for a provider GIF, the provider's own
   * preview URL (already on screen in the picker).
   */
  preview: string;
  /** A GIF chosen from the search provider: imported server-side by id rather than uploaded. */
  providerId?: string;
  /** An animated GIF, labelled as such in the tray. */
  gif?: boolean;
  state: AttachmentState;
  progress: number;
  assetId?: string;
  error?: string;
  /** A scoped profile attempt is retired instead of issuing another ticket after an ambiguous outcome. */
  retryBlocked?: boolean;
  alt: string;
  /** A video, previewed with a player and required to be the only attachment. */
  video: boolean;
}

/**
 * Photos attached to something being composed: upload, progress, cancel, retry, reorder, alt text.
 *
 * Uploading starts the moment a file is chosen, so by the time somebody has written their caption the photo
 * is usually already in storage. Nothing is lost on a failed upload — the file stays in the tray with a retry,
 * and the words in the composer are untouched.
 */
export function useAttachments(
  max: number,
  options: { allowVideo?: boolean; allowGif?: boolean; ownerScope?: UploadOwnerScope } = {},
) {
  const t = useT();
  const allowVideo = options.allowVideo ?? false;
  const allowGif = options.allowGif ?? false;
  const ownerScope = options.ownerScope;
  const [items, setItems] = useState<Attachment[]>([]);
  const handles = useRef(new Map<string, UploadHandle>());
  const uploads = useRef(new Map<string, symbol>());
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const patch = useCallback((localId: string, change: Partial<Attachment>) => {
    setItems((current) =>
      current.map((item) => (item.localId === localId ? { ...item, ...change } : item)),
    );
  }, []);

  const run = useCallback(
    async (localId: string, file: File) => {
      const active = uploads.current;
      if (active.has(localId)) {
        return;
      }
      const attempt = Symbol();
      active.set(localId, attempt);
      try {
        patch(localId, { state: 'uploading', progress: 0, error: undefined, assetId: undefined });
        let issued: Awaited<ReturnType<typeof requestUploadTicket>>;
        try {
          issued = ownerScope
            ? await requestUploadTicket(file.type, file.size, ownerScope)
            : await requestUploadTicket(file.type, file.size);
        } catch {
          // A browser-to-action network failure never reaches the action's API error handler.
          if (active.get(localId) === attempt) {
            patch(localId, {
              state: 'failed',
              error: t('attachments.startFailed'),
              ...(ownerScope ? { retryBlocked: true } : {}),
            });
          }
          return;
        }
        if (active.get(localId) !== attempt) {
          return;
        }
        if (!issued.ok || !issued.ticket) {
          patch(localId, {
            state: 'failed',
            error: issued.error ?? t('attachments.startFailed'),
            ...(ownerScope ? { retryBlocked: true } : {}),
          });
          return;
        }
        const { ticket } = issued;
        patch(localId, { assetId: ticket.assetId });
        if (ownerScope) {
          try {
            if (!(await verifyCurrentStepUpScope(ownerScope.userId, ownerScope.binding)).ok) {
              patch(localId, {
                state: 'failed',
                error: t('settings.profilePage.saveUnconfirmed'),
                retryBlocked: true,
              });
              return;
            }
          } catch {
            patch(localId, {
              state: 'failed',
              error: t('settings.profilePage.saveUnconfirmed'),
              retryBlocked: true,
            });
            return;
          }
          if (active.get(localId) !== attempt) return;
        }

        const handle = putToStorage(ticket.url, ticket.method, ticket.headers, file, (fraction) =>
          patch(localId, { progress: fraction }),
        );
        handles.current.set(localId, handle);
        try {
          await handle.promise;
        } catch (error) {
          if (active.get(localId) === attempt && !(error instanceof UploadAborted)) {
            patch(localId, {
              state: 'failed',
              error: error instanceof Error ? error.message : t('attachments.uploadFailed'),
              ...(ownerScope ? { retryBlocked: true } : {}),
            });
          }
          return;
        } finally {
          if (handles.current.get(localId) === handle) {
            handles.current.delete(localId);
          }
        }
        if (active.get(localId) !== attempt) {
          return;
        }

        patch(localId, { state: 'finishing' });
        let completed: Awaited<ReturnType<typeof completeUpload>>;
        try {
          completed = ownerScope
            ? await completeUpload(ticket.assetId, ownerScope)
            : await completeUpload(ticket.assetId);
        } catch {
          patch(localId, {
            state: 'failed',
            error: t('attachments.uploadFailed'),
            ...(ownerScope ? { retryBlocked: true } : {}),
          });
          return;
        }
        if (active.get(localId) !== attempt) return;
        if (!completed.ok) {
          patch(localId, {
            state: 'failed',
            error: completed.error ?? t('attachments.uploadFailed'),
            ...(ownerScope ? { retryBlocked: true } : {}),
          });
          return;
        }
        patch(localId, { state: 'done', progress: 1 });
      } finally {
        if (active.get(localId) === attempt) {
          active.delete(localId);
        }
      }
    },
    [patch, t, ownerScope],
  );

  /** Imports a provider GIF by id. No bytes pass through the browser; the API fetches it from the provider. */
  const runImport = useCallback(
    async (localId: string, providerId: string) => {
      patch(localId, { state: 'finishing', progress: 0, error: undefined, assetId: undefined });
      const imported = await importGif(providerId);
      if (!imported.ok || !imported.media) {
        patch(localId, { state: 'failed', error: imported.error ?? t('attachments.uploadFailed') });
        return;
      }
      patch(localId, { state: 'done', progress: 1, assetId: imported.media.id });
    },
    [patch, t],
  );

  /** Adds files, refusing what cannot work before spending any bandwidth on it. */
  const add = useCallback(
    (files: FileList | File[]): string[] => {
      const problems: string[] = [];
      const room = max - itemsRef.current.length;
      const chosen = Array.from(files);
      if (chosen.length > room) {
        problems.push(
          room <= 0
            ? t('attachments.tooMany', { count: max })
            : t('attachments.onlyRoom', { count: room }),
        );
      }
      const accepted: Attachment[] = [];
      for (const file of chosen.slice(0, Math.max(0, room))) {
        const problem = precheck(file, allowVideo, allowGif);
        if (problem) {
          problems.push(problem);
          continue;
        }
        const video = isVideoFile(file);
        // A video post carries one video and nothing else: the reader gets a player, not a gallery.
        const existing = itemsRef.current.length + accepted.length;
        if (video && existing > 0) {
          problems.push(t('attachments.videoAlone', { name: file.name }));
          continue;
        }
        if (
          !video &&
          (itemsRef.current.some((item) => item.video) || accepted.some((item) => item.video))
        ) {
          problems.push(t('attachments.removeVideo', { name: file.name }));
          continue;
        }
        accepted.push({
          localId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
          file,
          preview: URL.createObjectURL(file),
          state: 'uploading',
          progress: 0,
          alt: '',
          video,
          gif: file.type === 'image/gif',
        });
      }
      if (accepted.length > 0) {
        setItems((current) => [...current, ...accepted]);
        for (const item of accepted) {
          void run(item.localId, fileOf(item));
        }
      }
      return problems;
    },
    [max, run, allowVideo, allowGif, t],
  );

  /** Adds a GIF chosen in the provider picker. Same room and video rules as a file. */
  const addProviderGif = useCallback(
    (gif: { id: string; previewUrl: string; title?: string | null }): string | null => {
      if (ownerScope) return t('settings.profilePage.photoFailed');
      if (itemsRef.current.length >= max) {
        return t('attachments.tooMany', { count: max });
      }
      if (itemsRef.current.some((item) => item.video)) {
        return t('attachments.removeVideo', {
          name: gif.title?.trim() ? gif.title : t('gifPicker.untitled'),
        });
      }
      const item: Attachment = {
        localId: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        preview: gif.previewUrl,
        providerId: gif.id,
        state: 'finishing',
        progress: 0,
        // The provider's description is a reasonable starting point; the author can change it before posting.
        alt: (gif.title ?? '').slice(0, 1000),
        video: false,
        gif: true,
      };
      setItems((current) => [...current, item]);
      void runImport(item.localId, gif.id);
      return null;
    },
    [max, runImport, t, ownerScope],
  );

  const remove = useCallback(
    (localId: string) => {
      const item = itemsRef.current.find((candidate) => candidate.localId === localId);
      uploads.current.delete(localId);
      handles.current.get(localId)?.abort();
      handles.current.delete(localId);
      if (item) {
        if (item.file) {
          URL.revokeObjectURL(item.preview);
        }
        if (item.assetId) {
          // Best effort: an orphaned upload expires from the uploads bucket on its own lifecycle anyway.
          void (ownerScope ? discardMedia(item.assetId, ownerScope) : discardMedia(item.assetId));
        }
      }
      setItems((current) => current.filter((candidate) => candidate.localId !== localId));
    },
    [ownerScope],
  );

  const retry = useCallback(
    (localId: string) => {
      const item = itemsRef.current.find((candidate) => candidate.localId === localId);
      if (item?.retryBlocked) return;
      if (item?.providerId) {
        void runImport(localId, item.providerId);
      } else if (item?.file && item.state === 'failed') {
        void run(localId, item.file);
      }
    },
    [run, runImport],
  );

  const move = useCallback((localId: string, delta: -1 | 1) => {
    setItems((current) => {
      const index = current.findIndex((item) => item.localId === localId);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= current.length) {
        return current;
      }
      const next = [...current];
      const [moved] = next.splice(index, 1);
      if (moved) {
        next.splice(target, 0, moved);
      }
      return next;
    });
  }, []);

  const setAlt = useCallback((localId: string, alt: string) => patch(localId, { alt }), [patch]);

  /** Forgets only the matching ready drafts confirmed sent, never deleting their stored assets. */
  const forgetSent = useCallback((sent: readonly { localId: string; assetId: string }[]) => {
    if (sent.length === 0) return;
    const assets = new Map(sent.map((item) => [item.localId, item.assetId]));
    const confirmed = (item: Attachment) =>
      item.state === 'done' &&
      item.assetId !== undefined &&
      assets.get(item.localId) === item.assetId;
    for (const item of itemsRef.current) {
      if (confirmed(item) && item.file) URL.revokeObjectURL(item.preview);
    }
    setItems((current) => current.filter((item) => !confirmed(item)));
  }, []);

  /** Forgets everything after a successful post, without deleting the now-attached assets. */
  const clear = useCallback(() => {
    uploads.current.clear();
    for (const item of itemsRef.current) {
      if (item.file) {
        URL.revokeObjectURL(item.preview);
      }
    }
    setItems([]);
  }, []);

  useEffect(() => {
    const active = uploads.current;
    const inflight = handles.current;
    return () => {
      active.clear();
      for (const handle of inflight.values()) {
        handle.abort();
      }
    };
  }, []);

  const busy = items.some((item) => item.state === 'uploading' || item.state === 'finishing');
  const failed = items.some((item) => item.state === 'failed');
  const ready = items.filter((item) => item.state === 'done' && item.assetId);

  return {
    items,
    add,
    addProviderGif,
    remove,
    retry,
    move,
    setAlt,
    clear,
    forgetSent,
    busy,
    failed,
    ready,
  };
}

/** The file of an attachment just built from one — always present there. */
function fileOf(item: Attachment): File {
  if (!item.file) {
    throw new Error('attachment without a file');
  }
  return item.file;
}
