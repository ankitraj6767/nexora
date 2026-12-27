import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { getViewer } from '@/lib/viewer';
import { getT } from '@/i18n/server';
import { readFollowedPages, validPageActor } from '@/lib/managed-pages';
import { ManagedPagesScope } from '../../managed/ManagedPagesScope';
import { OwnPageNavigation } from '../../OwnPageNavigation';
const DIRECTORY_PATH = '/pages/directory/following';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('pages.followingDirectory.title') };
}

export default async function FollowingPages({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const [viewer, t] = await Promise.all([getViewer(), getT()]);
  if (viewer.kind === 'anonymous') redirect('/login');
  if (viewer.kind === 'expired') redirect('/session/expired');

  const viewerId = validPageActor(viewer.me?.userId) ? viewer.me.userId : undefined;
  const params = await searchParams;
  const read = await readFollowedPages(viewerId, params?.cursor);

  return (
    <div className="space-y-16">
      <header>
        <Link href="/pages" prefetch={false} className="nx-btn-secondary">
          {t('pages.followingDirectory.discover')}
        </Link>
        <h1 className="mt-12 text-xl">{t('pages.followingDirectory.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('pages.followingDirectory.lead')}</p>
      </header>

      {read.kind !== 'ready' || !viewerId ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p>
            {t(
              read.kind === 'invalid'
                ? 'pages.ownDirectory.invalidCursor'
                : read.kind === 'denied'
                  ? 'pages.followingDirectory.denied'
                  : 'pages.followingDirectory.unavailable',
            )}
          </p>
          {read.kind === 'invalid' || (read.kind === 'unavailable' && read.retry) ? (
            <a href={DIRECTORY_PATH} className="nx-btn-secondary mt-12">
              {t(read.kind === 'invalid' ? 'pages.ownDirectory.first' : 'common.retry')}
            </a>
          ) : null}
        </div>
      ) : (
        <ManagedPagesScope key={viewerId} viewerId={viewerId}>
          {read.items.length === 0 ? (
            <p className="nx-card p-24 text-center">
              {t(
                read.nextCursor
                  ? 'pages.ownDirectory.emptyContinuation'
                  : 'pages.followingDirectory.empty',
              )}
            </p>
          ) : (
            <ul className="grid gap-12 sm:grid-cols-2">
              {read.items.map((card) => (
                <li key={card.id}>
                  <Link
                    href={`/pages/${card.id}`}
                    prefetch={false}
                    className="nx-card nx-focusable block p-16"
                  >
                    <p className="font-semibold text-text">{card.name}</p>
                    <p className="text-sm text-text-muted">{card.category}</p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <OwnPageNavigation
            base={DIRECTORY_PATH}
            nextCursor={read.nextCursor}
            older={read.older}
            t={t}
          />
        </ManagedPagesScope>
      )}
    </div>
  );
}
