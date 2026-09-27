'use client';

import Link from 'next/link';
import type { SharedPost } from '@/lib/types';
import { relativeTime } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import { PostMedia } from '../(app)/PostMedia';

/**
 * The original inside a repost or quote.
 *
 * `unavailable` means the original was deleted or the viewer may not see it; the server then sends nothing
 * else about it, and this says so rather than rendering an empty frame — or, worse, a stale copy.
 */
export function SharedPostCard({ shared }: { shared: SharedPost }) {
  const { t, formatLocale } = useLocale();
  if (shared.unavailable || !shared.id) {
    return (
      <p className="mt-12 rounded-md border border-dashed border-border p-12 text-sm text-text-muted">
        {t('post.originalUnavailable')}
      </p>
    );
  }
  const name =
    shared.authorDisplayName ??
    (shared.authorHandle ? `@${shared.authorHandle}` : t('common.someone'));
  return (
    <div className="mt-12 rounded-md border border-border p-12">
      <p className="flex flex-wrap items-center gap-6 text-xs text-text-muted">
        {shared.authorHandle ? (
          <Link
            href={`/u/${shared.authorHandle}`}
            className="nx-focusable rounded-sm text-sm font-semibold text-text hover:underline"
          >
            {name}
          </Link>
        ) : (
          <span className="text-sm font-semibold text-text">{name}</span>
        )}
        {shared.createdAt ? (
          <>
            <span aria-hidden="true">·</span>
            <time dateTime={shared.createdAt}>{relativeTime(shared.createdAt, formatLocale)}</time>
          </>
        ) : null}
      </p>
      {shared.body ? (
        <Link
          href={`/p/${shared.id}`}
          className="nx-focusable mt-4 block whitespace-pre-wrap rounded-sm text-sm text-text hover:underline"
        >
          {shared.body}
        </Link>
      ) : null}
      {shared.media && shared.media.length > 0 ? <PostMedia media={shared.media} /> : null}
    </div>
  );
}
