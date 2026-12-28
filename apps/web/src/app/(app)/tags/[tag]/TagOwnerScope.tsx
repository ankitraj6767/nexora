'use client';
import { useRef, type ReactNode } from 'react';
import { useReactionViewer } from '@/app/_post/reactions';
import { useT } from '@/i18n/client';
import { tagPath } from '@/lib/hashtags';
/** The ordinary signed-in tag projection may contain viewer-specific and private post rows. */
export function TagOwnerScope({
  viewerId,
  tag,
  children,
}: {
  viewerId: string;
  tag: string;
  children: ReactNode;
}) {
  const active = useReactionViewer(),
    t = useT(),
    retired = useRef(false),
    original = useRef({ viewerId, tag });
  if (active !== viewerId || original.current.viewerId !== viewerId || original.current.tag !== tag)
    retired.current = true;
  if (!retired.current) return children;
  return (
    <section role="alert" className="nx-card p-24 space-y-8 text-center">
      <p>{t('tags.statusUnavailable')}</p>
      <a href={tagPath(tag)} className="nx-btn-secondary">
        {t('tags.newest')}
      </a>
    </section>
  );
}
