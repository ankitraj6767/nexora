import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { readManagedPages, validPageActor } from '@/lib/managed-pages';
import { ManagedPagesScope } from './ManagedPagesScope';
import { OwnPageNavigation } from '../OwnPageNavigation';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('pages.managed.title'), robots: { index: false, follow: false } };
}
export default async function ManagedPagesPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[] }>;
}) {
  const t = await getT();
  const viewer = await getViewer().catch(() => null);
  const viewerId =
    viewer?.kind === 'signed-in' && validPageActor(viewer.me.userId) ? viewer.me.userId : undefined;
  const params = await searchParams;
  const read = viewer
    ? await readManagedPages(viewerId, params?.cursor)
    : { kind: 'unavailable' as const, retry: true };
  return (
    <div className="space-y-16">
      <header className="flex flex-wrap items-start justify-between gap-12">
        <div>
          <h1 className="text-xl">{t('pages.managed.title')}</h1>
          <p className="mt-4 text-sm text-text-muted">{t('pages.managed.bounded')}</p>
        </div>
        <div className="flex flex-wrap gap-8">
          <Link href="/pages" prefetch={false} className="nx-btn-secondary">
            {t('pages.followingDirectory.discover')}
          </Link>
          <Link href="/pages/new" prefetch={false} className="nx-btn-primary">
            {t('pages.createPage')}
          </Link>
        </div>
      </header>
      {read.kind === 'ready' && viewerId ? (
        <ManagedPagesScope key={viewerId} viewerId={viewerId}>
          {read.items.length ? (
            <ul className="grid gap-12 sm:grid-cols-2">
              {read.items.map((row) => (
                <li key={row.id}>
                  <Link
                    href={`/pages/${row.id}`}
                    prefetch={false}
                    className="nx-card nx-focusable block space-y-4 p-16"
                  >
                    <p className="font-semibold text-text">{row.name}</p>
                    <p className="text-sm text-text-muted">
                      /{row.slug} · {row.category}
                    </p>
                    <p className="text-xs text-text-muted">
                      {row.state === 'DRAFT'
                        ? t('pages.managed.draft')
                        : row.state === 'PUBLISHED'
                          ? t('pages.managed.published')
                          : t('pages.managed.unpublished')}{' '}
                      ·{' '}
                      {row.role === 'ADMIN'
                        ? t('pages.roles.role.ADMIN')
                        : row.role === 'EDITOR'
                          ? t('pages.roles.role.EDITOR')
                          : t('pages.roles.role.ANALYST')}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="nx-card p-16 text-sm text-text-muted">
              {t(read.nextCursor ? 'pages.ownDirectory.emptyContinuation' : 'pages.managed.empty')}
            </p>
          )}
          <OwnPageNavigation
            base="/pages/managed"
            nextCursor={read.nextCursor}
            older={read.older}
            t={t}
          />
        </ManagedPagesScope>
      ) : (
        <div role="alert" className="nx-card space-y-8 p-16">
          <p className="text-sm text-text">
            {read.kind === 'denied'
              ? t('pages.managed.denied')
              : read.kind === 'invalid'
                ? t('pages.ownDirectory.invalidCursor')
                : t('pages.managed.unavailable')}
          </p>
          {/* A deliberate fresh document read, not an in-place Flight retry of stale protected rows. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/pages/managed" className="nx-btn-secondary">
            {t(read.kind === 'invalid' ? 'pages.ownDirectory.first' : 'common.retry')}
          </a>
        </div>
      )}
    </div>
  );
}
