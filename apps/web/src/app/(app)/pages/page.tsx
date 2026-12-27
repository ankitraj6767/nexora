import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { compactCount } from '@/lib/format';
import type { Page, PageView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { Avatar } from '../Avatar';
export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('nav.pages') };
}

/**
 * Discover pages, or search them.
 *
 * `GET /pages` returns only published pages, per-caller viewer state resolved by the server. Search
 * runs over the same candidate set. A signed-in reader also sees which they already follow, so the
 * card can say "Following" rather than offer a button that would be a no-op.
 */
export default async function PagesDiscoverPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; cursor?: string }>;
}) {
  const { q, cursor } = await searchParams;
  const t = await getT();

  let pages: PageView[] = [];
  let nextCursor: string | null | undefined;
  let error: string | null = null;

  try {
    if (q?.trim()) {
      // Search returns a bare array, not a Page envelope.
      pages = await api<PageView[]>(`/api/v1/pages/search?q=${encodeURIComponent(q.trim())}`);
    } else {
      const query = new URLSearchParams({ limit: '24' });
      if (cursor) query.set('cursor', cursor);
      const page = await api<Page<PageView>>(`/api/v1/pages?${query.toString()}`);
      pages = page.items;
      nextCursor = page.nextCursor;
    }
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('pages.loadError');
  }

  return (
    <div className="space-y-16">
      <header className="flex flex-wrap items-center justify-between gap-12">
        <div>
          <h1 className="text-xl">{t('nav.pages')}</h1>
          <p className="mt-4 text-sm text-text-muted">{t('pages.lead')}</p>
        </div>
        <div className="flex flex-wrap gap-8">
          <Link href="/pages/directory/following" prefetch={false} className="nx-btn-secondary">
            {t('pages.followingDirectory.title')}
          </Link>
          <Link href="/pages/managed" prefetch={false} className="nx-btn-secondary">
            {t('pages.managed.title')}
          </Link>
          <Link href="/pages/new" className="nx-btn-primary">
            {t('pages.createPage')}
          </Link>
        </div>
      </header>

      {/* Search is a GET form, so a query is shareable and back/forward works. */}
      <form action="/pages" className="flex gap-8">
        <input
          type="search"
          name="q"
          defaultValue={q ?? ''}
          placeholder={t('pages.searchPages')}
          aria-label={t('pages.searchPages')}
          className="nx-input"
        />
        <button type="submit" className="nx-btn-secondary">
          {t('common.search')}
        </button>
      </form>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
        </div>
      ) : null}

      {!error && pages.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{q ? t('pages.noMatch') : t('pages.noneYet')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {q ? t('pages.noMatchBody') : t('pages.noneYetBody')}
          </p>
        </div>
      ) : null}

      {pages.length > 0 ? (
        <ul className="grid gap-12 sm:grid-cols-2">
          {pages.map((page) => (
            <li key={page.id}>
              <Link
                href={`/pages/${page.id}`}
                className="nx-card nx-focusable flex items-center gap-12 p-16 transition-colors duration-fast hover:bg-surface-hover"
              >
                <Avatar displayName={page.name} size="md" />
                <div className="min-w-0">
                  <p className="flex items-center gap-6 truncate text-sm font-semibold text-text">
                    {page.name}
                    {page.verified ? (
                      <span
                        className="text-accent"
                        title={t('pages.verified')}
                        aria-label={t('pages.verified')}
                      >
                        ✓
                      </span>
                    ) : null}
                  </p>
                  <p className="truncate text-xs text-text-muted">
                    {t('pages.followersLine', {
                      category: page.category,
                      count: compactCount(page.followerCount),
                    })}
                    {page.viewerFollows ? ` · ${t('pages.following')}` : ''}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}

      {nextCursor ? (
        <div className="flex justify-center pb-32">
          <Link
            href={`/pages?cursor=${encodeURIComponent(nextCursor)}`}
            className="nx-btn-secondary"
          >
            {t('pages.showMore')}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
