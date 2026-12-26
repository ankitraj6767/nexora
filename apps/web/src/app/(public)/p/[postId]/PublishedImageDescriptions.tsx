'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { PostMedia } from '@/app/(app)/PostMedia';
import { useReactionViewer } from '@/app/_post/reactions';
import { useT } from '@/i18n/client';
import type { MediaView } from '@/lib/types';
import { imageDescription, type ImageDescriptionScope } from '@/lib/post-image-description';
import { savePublishedImageDescription } from './image-description-actions';

type Change = { source: string; description: string };

/** Keep a confirmed description local to this exact post and image. The media bytes and signed
 * rendition URLs remain the normal authorized PostMedia projection. No competing Flight refresh
 * or reset of the post's other drafts is needed to expose the new accessible image name.
 */
export function PublishedImageDescriptions({
  postId,
  viewerId,
  authorPageId,
  media,
  editableIds,
}: {
  postId: string;
  viewerId: string;
  authorPageId?: string;
  media: MediaView[];
  editableIds: string[];
}) {
  const t = useT();
  const activeViewer = useReactionViewer();
  const retired = useRef(false);
  if (activeViewer !== viewerId) retired.current = true;
  const ownerMatches = activeViewer === viewerId && !retired.current;
  const [changes, setChanges] = useState<Record<string, Change>>({});
  const display = media.map((item) => {
    const patch = changes[item.id];
    return ownerMatches && editableIds.includes(item.id) && patch?.source === imageDescription(item)
      ? { ...item, altText: patch.description }
      : item;
  });
  // Do not carry an old local projection if the current authorised record changes or disappears.
  useEffect(() => {
    setChanges((previous) => {
      const next = Object.fromEntries(
        Object.entries(previous).filter(
          ([id, change]) =>
            ownerMatches &&
            editableIds.includes(id) &&
            media.some((item) => item.id === id && imageDescription(item) === change.source),
        ),
      );
      return Object.keys(next).length === Object.keys(previous).length ? previous : next;
    });
  }, [media, editableIds, ownerMatches]);

  return (
    <>
      <PostMedia media={display} all={true} />
      {ownerMatches && editableIds.length > 0 ? (
        <details className="mt-12 rounded-lg border border-border p-12">
          <summary className="nx-focusable cursor-pointer text-sm font-semibold text-text">
            {t('post.imageDescriptions.title')}
          </summary>
          <p className="mt-4 text-xs text-text-muted">{t('post.imageDescriptions.help')}</p>
          <div className="mt-12 space-y-12">
            {display
              .filter((item) => editableIds.includes(item.id))
              .map((item) => {
                const source = media.find((candidate) => candidate.id === item.id);
                const base = imageDescription(item);
                const sourceAlt = imageDescription(source);
                if (base === null || sourceAlt === null) return null;
                return (
                  <ImageDescriptionEditor
                    key={item.id}
                    scope={{ postId, viewerId, authorPageId, assetId: item.id, base }}
                    index={media.findIndex((candidate) => candidate.id === item.id) + 1}
                    ownerCurrent={() => !retired.current}
                    onSaved={(description) =>
                      setChanges((previous) => ({
                        ...previous,
                        [item.id]: { source: sourceAlt, description },
                      }))
                    }
                  />
                );
              })}
          </div>
        </details>
      ) : null}
    </>
  );
}

function ImageDescriptionEditor({
  scope,
  index,
  ownerCurrent,
  onSaved,
}: {
  scope: ImageDescriptionScope;
  index: number;
  ownerCurrent: () => boolean;
  onSaved: (description: string) => void;
}) {
  const t = useT();
  const id = useId();
  const [draft, setDraft] = useState(scope.base);
  const [base, setBase] = useState(scope.base);
  const [unknown, setUnknown] = useState(false);
  const [notice, setNotice] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const locked = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const sourceChanged = scope.base !== base;
  const frozen = pending || unknown || sourceChanged;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (locked.current || frozen || draft.trim() === base || !ownerCurrent()) return;
    locked.current = true;
    setPending(true);
    setNotice(false);
    setError(undefined);
    void (async () => {
      try {
        const result = await savePublishedImageDescription(scope, draft);
        if (!mounted.current || !ownerCurrent()) return;
        if (result.ok && result.description === draft.trim()) {
          setBase(result.description);
          setDraft(result.description);
          onSaved(result.description);
          setNotice(true);
          locked.current = false;
          return;
        }
        if (!result.ok) setError(result.error);
      } catch {
        // A transport failure may conceal a committed change, so the draft remains for review.
      } finally {
        if (mounted.current && ownerCurrent()) setPending(false);
      }
      if (mounted.current && ownerCurrent()) setUnknown(true);
    })();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <label htmlFor={id} className="block text-sm font-medium text-text">
        {t('post.imageDescriptions.label', { n: index })}
      </label>
      <textarea
        id={id}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          setNotice(false);
        }}
        className="nx-input w-full resize-y"
        rows={2}
        maxLength={1000}
        disabled={frozen}
      />
      <button
        type="submit"
        className="nx-btn-secondary text-xs"
        disabled={frozen || draft.trim() === base}
      >
        {t('post.imageDescriptions.save')}
      </button>
      {notice && !sourceChanged ? (
        <p role="status" className="text-xs text-text-muted">
          {t('post.imageDescriptions.saved')}
        </p>
      ) : null}
      {unknown || sourceChanged ? (
        <div className="space-y-4">
          <p role="alert" className="text-xs text-danger">
            {error ?? t('post.imageDescriptions.unconfirmed')}
          </p>
          <button
            type="button"
            className="nx-focusable text-xs underline"
            onClick={() => window.location.reload()}
          >
            {t('post.reviewPost')}
          </button>
        </div>
      ) : null}
    </form>
  );
}
