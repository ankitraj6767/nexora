'use client';

import { useT } from '@/i18n/client';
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
  const t = useT();
  if (items.length === 0) {
    return null;
  }
  return (
    <ul
      aria-label={t('attachments.trayLabel')}
      className="mt-12 grid grid-cols-2 gap-8 sm:grid-cols-3"
    >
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
                  aria-label={item.alt || t('attachments.video', { n: position })}
                  className={`h-full w-full object-cover ${item.state === 'done' ? '' : 'opacity-60'}`}
                />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={item.preview}
                  alt={item.alt || t('attachments.photo', { n: position })}
                  className={`h-full w-full object-cover ${item.state === 'done' ? '' : 'opacity-60'}`}
                />
              )}
              {item.gif ? (
                <span className="absolute start-4 top-4 rounded-sm bg-surface/90 px-4 text-2xs font-semibold">
                  {t('attachments.gifBadge')}
                </span>
              ) : null}
              {item.state === 'uploading' || item.state === 'finishing' ? (
                <div className="absolute inset-x-0 bottom-0 bg-surface/90 px-8 py-4">
                  <div
                    role="progressbar"
                    aria-label={t('attachments.uploading', { n: position })}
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
                      ? t('attachments.finishing')
                      : `${Math.round(item.progress * 100)}%`}
                  </p>
                </div>
              ) : null}
              {item.state === 'failed' ? (
                <div
                  role="alert"
                  className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-surface/90 p-8 text-center"
                >
                  <p className="text-2xs text-danger">{item.error ?? t('attachments.failed')}</p>
                  <button
                    type="button"
                    className="nx-btn-secondary px-8 py-2 text-xs"
                    onClick={() => onRetry(item.localId)}
                  >
                    {t('attachments.retry')}
                  </button>
                </div>
              ) : null}
            </div>
            <div className="space-y-4 p-8">
              <label className="sr-only" htmlFor={`alt-${item.localId}`}>
                {t('attachments.describeLabel', { n: position })}
              </label>
              <input
                id={`alt-${item.localId}`}
                value={item.alt}
                onChange={(event) => onAlt(item.localId, event.target.value)}
                maxLength={1000}
                placeholder={t('attachments.describePlaceholder')}
                className="nx-input py-4 text-xs"
              />
              <div className="flex items-center justify-between gap-4">
                <span className="flex gap-2">
                  <button
                    type="button"
                    className="nx-btn-ghost px-6 py-2 text-xs"
                    disabled={index === 0}
                    onClick={() => onMove(item.localId, -1)}
                    aria-label={t('attachments.moveEarlier', { n: position })}
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    className="nx-btn-ghost px-6 py-2 text-xs"
                    disabled={index === items.length - 1}
                    onClick={() => onMove(item.localId, 1)}
                    aria-label={t('attachments.moveLater', { n: position })}
                  >
                    →
                  </button>
                </span>
                <button
                  type="button"
                  className="nx-btn-ghost px-6 py-2 text-xs text-danger"
                  onClick={() => onRemove(item.localId)}
                  aria-label={t('attachments.remove', { n: position })}
                >
                  {item.state === 'uploading' ? t('common.cancel') : t('common.remove')}
                </button>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
