import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import { compactCount } from '@/lib/format';
import type { Page, PageView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { Avatar } from '../Avatar';
// Native Page categories use Java String.trim(), preserving case and all other Unicode characters.
function categoryValue(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  return value.slice(start, end);
}

function discoveryHref(category?: string, cursor?: string): string {
  const params = [];
  if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
  if (category) params.push(`category=${encodeURIComponent(category)}`);
  return params.length ? `/pages?${params.join('&')}` : '/pages';
}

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
  searchParams: Promise<{
    q?: string | string[];
    cursor?: string | string[];
    category?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const q = typeof params.q === 'string' ? params.q.trim() : undefined;
  const cursor = typeof params.cursor === 'string' ? params.cursor : undefined;
  const category = typeof params.category === 'string' ? categoryValue(params.category) : undefined;
  const invalid =
    Array.isArray(params.q) ||
    Array.isArray(params.cursor) ||
    Array.isArray(params.category) ||
    (params.category !== undefined && (!category || category.length > 48 || Boolean(q))) ||
    (!q && Boolean(cursor) && !cursor?.trim());
  const t = await getT();

  let pages: PageView[] = [];
  let nextCursor: string | null | undefined;
  let error: string | null = null;

  let recovery: { href: string; label: string } | null = null;
  try {
    if (invalid) {
      error = t('pages.categoryInvalid');
      recovery = { href: '/pages', label: t('pages.clearCategory') };
    } else if (q) {
      // Search returns a bare array, not a Page envelope.
      pages = await api<PageView[]>(`/api/v1/pages/search?q=${encodeURIComponent(q)}`);
    } else {
      const query = new URLSearchParams({ limit: '24' });
      if (cursor) query.set('cursor', cursor);
      if (category) query.set('category', category);
      const page = await api<Page<PageView>>(`/api/v1/pages?${query.toString()}`);
      if (
        !Array.isArray(page.items) ||
        (page.nextCursor != null &&
          (typeof page.nextCursor !== 'string' ||
            !page.nextCursor.trim() ||
            page.nextCursor === cursor))
      ) {
        throw new Error('Invalid page continuation');
      }
      pages = page.items;
      nextCursor = page.nextCursor;
    }
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('pages.loadError');
    if (
      caught instanceof ApiError &&
      caught.status === 400 &&
      caught.code === 'INVALID_CURSOR' &&
      !q
    ) {
      error = t('pages.categoryCursorInvalid');
      recovery = { href: discoveryHref(category), label: t('pages.categoryLatest') };
    } else if (!(caught instanceof ApiError) || caught.status === 429 || caught.status >= 500) {
      recovery = {
        href: q ? `/pages?q=${encodeURIComponent(q)}` : discoveryHref(category, cursor),
        label: t('common.retry'),
      };
    }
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

      {/* Category discovery is an independent GET, not a filter applied to bounded search results. */}
      <form action="/pages" method="get" className="flex gap-8">
        <input
          name="category"
          defaultValue={category ?? ''}
          placeholder={t('pages.categoryFilter')}
          aria-label={t('pages.categoryFilter')}
          maxLength={48}
          required
          className="nx-input"
        />
        <button type="submit" className="nx-btn-secondary">
          {t('pages.browseCategory')}
        </button>
      </form>
      {!invalid && category ? (
        <div className="flex flex-wrap items-center gap-8">
          <p className="text-sm text-text-muted">{t('pages.selectedCategory', { category })}</p>
          <Link href="/pages" prefetch={false} className="nx-btn-secondary">
            {t('pages.clearCategory')}
          </Link>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          {recovery ? (
            <a href={recovery.href} className="nx-btn-secondary mt-8">
              {recovery.label}
            </a>
          ) : null}
        </div>
      ) : null}

      {!error && pages.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">
            {nextCursor || (!q && cursor)
              ? t('pages.discoveryPageEmpty')
              : category
                ? t('pages.categoryEmpty')
                : q
                  ? t('pages.noMatch')
                  : t('pages.noneYet')}
          </h2>
          {!category && !nextCursor && (!cursor || q) ? (
            <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
              {q ? t('pages.noMatchBody') : t('pages.noneYetBody')}
            </p>
          ) : null}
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
              {!q &&
              !category &&
              typeof page.category === 'string' &&
              page.category &&
              page.category.length <= 48 &&
              categoryValue(page.category) === page.category ? (
                <Link
                  href={discoveryHref(page.category)}
                  prefetch={false}
                  className="nx-focusable mt-4 inline-block text-sm text-accent"
                >
                  {t('pages.browseCategoryName', { category: page.category })}
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {nextCursor ? (
        <div className="flex justify-center pb-32">
          <Link
            href={discoveryHref(category, nextCursor)}
            prefetch={false}
            className="nx-btn-secondary"
          >
            {t('pages.showMore')}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
