'use client';

import type { Attachment } from './useAttachments';

/**
 * The photos in a composer, before posting: preview, progress, alt text, order, remove, retry.
 *
 * Every control is a real button with a label naming the photo's position, so a screen-reader user hears
 * "Move photo 2 earlier" rather than an unlabelled arrow.
 */
export function AttachmentTray({
  items,
  onRemove,
  onRetry,
  onMove,
  onAlt,
}: {
  items: Attachment[];
  onRemove: (localId: string) => void;
  onRetry: (localId: string) => void;
  onMove: (localId: string, delta: -1 | 1) => void;
  onAlt: (localId: string, alt: string) => void;
}) {
  if (items.length === 0) {
    return null;
  }
  return (
    <ul aria-label="Attached photos" className="mt-12 grid grid-cols-2 gap-8 sm:grid-cols-3">
      {items.map((item, index) => {
        const position = index + 1;
        return (
          <li key={item.localId} className="overflow-hidden rounded-md border border-border">
            <div className="relative aspect-square bg-surface-sunken">
              {/* A local object URL; nothing here has left the device except via the upload itself. */}
              {item.video ? (
                <video
                  src={item.preview}
                  muted
                  playsInline
                  preload="metadata"
                  aria-label={item.alt || `Video ${position}`}
                  className={`h-full w-full object-cover ${item.state === 'done' ? '' : 'opacity-60'}`}
                />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={item.preview}
                  alt={item.alt || `Photo ${position}`}
                  className={`h-full w-full object-cover ${item.state === 'done' ? '' : 'opacity-60'}`}
                />
              )}
              {item.state === 'uploading' || item.state === 'finishing' ? (
                <div className="absolute inset-x-0 bottom-0 bg-surface/90 px-8 py-4">
                  <div
                    role="progressbar"
                    aria-label={`Uploading photo ${position}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(item.progress * 100)}
                    className="h-4 overflow-hidden rounded-full bg-border"
                  >
                    <div
                      className="h-full bg-accent transition-[width]"
                      style={{ width: `${Math.round(item.progress * 100)}%` }}
                    />
                  </div>
                  <p className="mt-2 text-2xs text-text-muted">
                    {item.state === 'finishing'
                      ? 'Finishing…'
                      : `${Math.round(item.progress * 100)}%`}
                  </p>
                </div>
              ) : null}
              {item.state === 'failed' ? (
                <div
                  role="alert"
                  className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-surface/90 p-8 text-center"
                >
                  <p className="text-2xs text-danger">{item.error ?? 'Upload failed.'}</p>
                  <button
                    type="button"
                    className="nx-btn-secondary px-8 py-2 text-xs"
                    onClick={() => onRetry(item.localId)}
                  >
                    Retry
                  </button>
                </div>
              ) : null}
            </div>
            <div className="space-y-4 p-8">
              <label className="sr-only" htmlFor={`alt-${item.localId}`}>
                Description of photo {position}
              </label>
              <input
                id={`alt-${item.localId}`}
                value={item.alt}
                onChange={(event) => onAlt(item.localId, event.target.value)}
                maxLength={1000}
                placeholder="Describe this photo"
                className="nx-input py-4 text-xs"
              />
              <div className="flex items-center justify-between gap-4">
                <span className="flex gap-2">
                  <button
                    type="button"
                    className="nx-btn-ghost px-6 py-2 text-xs"
                    disabled={index === 0}
                    onClick={() => onMove(item.localId, -1)}
                    aria-label={`Move photo ${position} earlier`}
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    className="nx-btn-ghost px-6 py-2 text-xs"
                    disabled={index === items.length - 1}
                    onClick={() => onMove(item.localId, 1)}
                    aria-label={`Move photo ${position} later`}
                  >
                    →
                  </button>
                </span>
                <button
                  type="button"
                  className="nx-btn-ghost px-6 py-2 text-xs text-danger"
                  onClick={() => onRemove(item.localId)}
                  aria-label={`Remove photo ${position}`}
                >
                  {item.state === 'uploading' ? 'Cancel' : 'Remove'}
                </button>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
