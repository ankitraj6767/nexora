'use client';

import { useState } from 'react';
import Link from 'next/link';
import { shortDate } from '@/lib/format';
import { formatBytes, kindLabel, statusOf, thumbnailOf } from '@/lib/media';
import type { MediaLibraryItem } from '@/lib/types';
import { MediaItemControls } from './MediaItemControls';

export function MediaLibraryCard({
  ownerId,
  item,
  where,
  captionsHref,
}: {
  ownerId: string;
  item: MediaLibraryItem;
  where: { label: string; href?: string };
  captionsHref?: string;
}) {
  const [description, setDescription] = useState(item.media.altText ?? '');
  const [deleted, setDeleted] = useState(false);
  const thumb = thumbnailOf(item.media);
  const status = statusOf(item.media.status);
  const describable = ['IMAGE', 'GIF', 'VIDEO'].includes(item.media.kind);
  if (deleted)
    return (
      <li className="nx-card p-12 space-y-8">
        <p role="status" className="text-sm text-success">
          Deleted
        </p>
        <button
          type="button"
          className="nx-btn-secondary"
          onClick={() => window.location.assign('/library')}
        >
          Refresh library
        </button>
      </li>
    );
  return (
    <li className="nx-card flex flex-col overflow-hidden">
      <div className="flex aspect-video items-center justify-center bg-surface-sunken">
        {thumb ? (
          // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL; next/image would cache it
          <img
            src={thumb.url}
            alt={description}
            className="h-full w-full object-cover"
            loading="lazy"
          />
        ) : (
          <span className="text-sm text-text-subtle">
            {item.media.status === 'READY'
              ? kindLabel(item.media.kind)
              : `${kindLabel(item.media.kind)} · ${status.label}`}
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-8 p-12">
        <div className="flex flex-wrap items-center gap-8 text-xs text-text-subtle">
          <span className="font-medium text-text">{kindLabel(item.media.kind)}</span>
          <span className={status.pill}>{status.label}</span>
          <span>{formatBytes(item.byteSize)}</span>
          <span aria-hidden>·</span>
          <time dateTime={item.createdAt}>{shortDate(item.createdAt)}</time>
        </div>
        {item.media.failureCode ? (
          <p className="text-xs text-warning">
            {item.media.status === 'REJECTED'
              ? 'This file was not accepted and can’t be shown.'
              : 'This file could not be processed. Upload it again to use it.'}
          </p>
        ) : null}
        <p className="text-xs text-text-muted">
          Used in:{' '}
          {where.href ? (
            <Link href={where.href} className="nx-focusable rounded-sm underline">
              {where.label}
            </Link>
          ) : (
            where.label
          )}
        </p>
        {item.media.kind === 'VIDEO' && captionsHref ? (
          <a href={captionsHref} className="nx-btn-secondary">
            View captions
          </a>
        ) : null}
        <MediaItemControls
          ownerId={ownerId}
          assetId={item.media.id}
          altText={description}
          onAltText={setDescription}
          onDeleted={() => setDeleted(true)}
          canDescribe={describable}
          inUse={Boolean(item.attachedToType)}
        />
      </div>
    </li>
  );
}
