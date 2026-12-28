import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { tagViewer } from '@/lib/tag-page';
import { readFollowedHashtags } from '@/lib/followed-hashtags';
import { followedTagHref, FOLLOWED_TAGS_HREF } from '@/lib/followed-tag-navigation';
import { FollowedTagRow, FollowedTagScope } from './FollowedTagRows';
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('tags.followed.title') };
}
export default async function FollowedHashtagPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const [{ cursor }, t, viewer] = await Promise.all([
    searchParams,
    getT(),
    getViewer().catch(() => null),
  ]);
  const actor =
    viewer?.kind === 'signed-in' && tagViewer(viewer.me?.userId) ? viewer.me.userId : undefined;
  const read = await readFollowedHashtags(actor, cursor);
  const heading = (
    <header className="space-y-8">
      <Link href="/settings" className="nx-focusable text-sm text-text-muted hover:underline">
        {t('settings.back')}
      </Link>
      <h1 className="text-xl">{t('tags.followed.title')}</h1>
      <p className="text-sm text-text-muted">{t('tags.followed.lead')}</p>
    </header>
  );
  if (read.kind !== 'ready')
    return (
      <div className="space-y-16">
        {heading}
        <section role="alert" className="nx-card space-y-8 p-24 text-center">
          <p>
            {t(
              read.kind === 'invalid-cursor'
                ? 'tags.followed.invalidCursor'
                : 'tags.followed.unavailable',
            )}
          </p>
          <a href={FOLLOWED_TAGS_HREF} className="nx-btn-secondary">
            {t('tags.followed.newest')}
          </a>
        </section>
      </div>
    );
  const { page, viewerId } = read;
  return (
    <FollowedTagScope key={viewerId} viewerId={viewerId}>
      <div className="space-y-16">
        {heading}
        {page.items.length > 0 ? (
          <ul className="space-y-8">
            {page.items.map((row) => (
              <li key={row.tag}>
                <FollowedTagRow
                  key={JSON.stringify([viewerId, row.tag, row.followedAt, read.cursor ?? null])}
                  selection={{ ...row, viewerId, cursor: read.cursor }}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            {t(
              page.nextCursor
                ? 'tags.followed.emptyPage'
                : read.cursor
                  ? 'tags.followed.end'
                  : 'tags.followed.empty',
            )}
          </p>
        )}
        <div className="flex flex-wrap justify-center gap-8">
          {read.cursor ? (
            <a href={FOLLOWED_TAGS_HREF} className="nx-btn-ghost">
              {t('tags.followed.newest')}
            </a>
          ) : null}
          {page.nextCursor ? (
            <a href={followedTagHref(page.nextCursor)} className="nx-btn-secondary">
              {t('tags.followed.older')}
            </a>
          ) : page.items.length > 0 ? (
            <p className="text-sm text-text-muted">{t('tags.followed.end')}</p>
          ) : null}
        </div>
      </div>
    </FollowedTagScope>
  );
}
