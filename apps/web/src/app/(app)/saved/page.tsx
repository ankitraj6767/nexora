import Link from 'next/link';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { BookmarkCollection, Page, PostView } from '@/lib/types';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { PostCard } from '../PostCard';
import { UnsaveButton } from './UnsaveButton';
import { SavedOwnerScope } from './SavedOwnerScope';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('saved.title') };
}

/**
 * The caller's saved posts.
 *
 * A bookmark is private — nothing else in the product reveals that a post was saved — so this is the
 * only place they appear. Entries are re-gated on read, so a post whose author later narrowed its
 * audience or blocked the saver simply stops showing up; a page can be shorter than the limit while
 * `nextCursor` still points to more, exactly as the API documents.
 *
 * Collections are shown as filter chips when the account has more than the default one, so a large
 * saved list stays navigable without inventing a folder UI the API does not model.
 */
export default async function SavedPage({
  searchParams,
}: {
  searchParams: Promise<{ collection?: string | string[]; cursor?: string | string[] }>;
}) {
  const { collection: requestedCollection, cursor: requestedCursor } = await searchParams;
  const [t, viewer] = await Promise.all([getT(), getViewer()]);
  const viewerId = viewer.kind === 'signed-in' ? viewer.me.userId : undefined;
  const malformed = Array.isArray(requestedCollection) || Array.isArray(requestedCursor);
  const collection = typeof requestedCollection === 'string' ? requestedCollection : undefined;
  const cursor = typeof requestedCursor === 'string' ? requestedCursor : undefined;
  const unsorted = collection === '';
  const all = collection === undefined;

  let page: Page<PostView> | null = null;
  let collections: BookmarkCollection[] = [];
  let error: string | null = malformed || !viewerId ? t('saved.loadError') : null;
  let retryHref: string | null = null;
  let resetUnsortedCursor = false;

  if (!malformed && viewerId) {
    try {
      const query = new URLSearchParams({ limit: '20' });
      // Missing means All; explicitly empty means the server's default collection.
      if (collection !== undefined) query.set('collection', collection);
      if (cursor) query.set('cursor', cursor);
      const [result, loadedCollections] = await Promise.all([
        api<Page<PostView>>(`/api/v1/bookmarks?${query.toString()}`).catch((caught: unknown) => {
          if (caught instanceof ApiError && (caught.status === 503 || caught.status === 504)) {
            return caught;
          }
          throw caught;
        }),
        api<BookmarkCollection[]>('/api/v1/bookmarks/collections'),
      ]);
      if (result instanceof ApiError) {
        error = result.message;
        // Do not expose the partial collection response. It only confirms the viewer's selected
        // filter. A real cursor is an opaque, unpadded base64url value; the API revalidates it.
        const collectionMatches =
          all || unsorted || loadedCollections.some((c) => c.name === collection);
        const cursorMatches = cursor === undefined || /^[A-Za-z0-9_-]{1,512}$/.test(cursor);
        if (
          collectionMatches &&
          cursorMatches &&
          (collection !== undefined || cursor !== undefined)
        ) {
          query.delete('limit');
          retryHref = `/saved?${query.toString()}`;
        }
      } else {
        page = result;
        collections = loadedCollections;
      }
    } catch (caught) {
      error = !unsorted && caught instanceof ApiError ? caught.message : t('saved.loadError');
      resetUnsortedCursor =
        unsorted &&
        caught instanceof ApiError &&
        caught.status === 400 &&
        caught.code === 'INVALID_CURSOR';
    }
  }

  // Keep the explicit Unsorted filter visible on a verified default page, including an empty one.
  const namedCollections = collections.filter((c): c is BookmarkCollection & { name: string } =>
    Boolean(c.name),
  );

  const defaultCollection = collections.find((c) => c.isDefault === true && c.name == null);
  const showCollections = namedCollections.length > 0 || (unsorted && page !== null);

  const nextHref = page?.nextCursor
    ? `/saved?${new URLSearchParams({
        ...(collection !== undefined ? { collection } : {}),
        cursor: page.nextCursor,
      }).toString()}`
    : null;

  const content = (
    <div className="space-y-16">
      <header>
        <h1 className="text-xl">{t('saved.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('saved.lead')}</p>
      </header>

      {showCollections ? (
        <nav aria-label={t('saved.collections')} className="flex flex-wrap gap-8">
          <Link
            href="/saved"
            prefetch={unsorted ? false : undefined}
            aria-current={all ? 'page' : undefined}
            className={`nx-focusable rounded-full border px-12 py-4 text-sm ${
              all ? 'border-accent text-text' : 'border-border text-text-muted hover:text-text'
            }`}
          >
            {t('saved.all')}
          </Link>
          {defaultCollection || unsorted ? (
            <Link
              href="/saved?collection="
              prefetch={false}
              aria-current={unsorted ? 'page' : undefined}
              className={`nx-focusable rounded-full border px-12 py-4 text-sm ${unsorted ? 'border-accent text-text' : 'border-border text-text-muted hover:text-text'}`}
            >
              {t('saved.unsorted')}
              {defaultCollection ? (
                <span className="text-text-subtle"> {defaultCollection.count}</span>
              ) : null}
            </Link>
          ) : null}
          {namedCollections.map((c) => (
            <Link
              key={c.name}
              href={`/saved?collection=${encodeURIComponent(c.name)}`}
              prefetch={unsorted ? false : undefined}
              aria-current={collection === c.name ? 'page' : undefined}
              className={`nx-focusable rounded-full border px-12 py-4 text-sm ${
                collection === c.name
                  ? 'border-accent text-text'
                  : 'border-border text-text-muted hover:text-text'
              }`}
            >
              {c.name} <span className="text-text-subtle">{c.count}</span>
            </Link>
          ))}
        </nav>
      ) : null}

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          {retryHref ? (
            // An ordinary GET reloads this exact page rather than reusing prefetched failed data.
            <a href={retryHref} className="nx-btn-secondary mt-16">
              {t('common.retry')}
            </a>
          ) : resetUnsortedCursor ? (
            <Link href="/saved?collection=" prefetch={false} className="nx-btn-secondary mt-16">
              {t('common.retry')}
            </Link>
          ) : !unsorted && !malformed ? (
            <Link href="/saved" className="nx-btn-secondary mt-16">
              {t('common.retry')}
            </Link>
          ) : null}
        </div>
      ) : null}

      {page?.items.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">
            {t(nextHref ? 'feed.emptyPage' : unsorted ? 'saved.emptyUnsorted' : 'saved.emptyTitle')}
          </h2>
          {nextHref || unsorted ? null : (
            <>
              <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
                {t('saved.emptyBody')}
              </p>
              <Link href="/feed" className="nx-btn-secondary mt-16">
                {t('saved.backToFeed')}
              </Link>
            </>
          )}
        </div>
      ) : null}

      {page && page.items.length > 0 ? (
        <ul className="space-y-16">
          {page.items.map((post) => (
            <li key={post.id} className="space-y-4">
              <PostCard post={post} />
              <div className="flex justify-end px-4">
                {viewerId ? (
                  <UnsaveButton
                    key={`${viewerId}:${post.id}`}
                    postId={post.id}
                    viewerId={viewerId}
                  />
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}

      {nextHref ? (
        <div className="flex justify-center pb-32">
          <Link
            href={nextHref}
            prefetch={unsorted || page?.items.length === 0 ? false : undefined}
            className="nx-btn-secondary"
          >
            {t('saved.showOlder')}
          </Link>
        </div>
      ) : page && page.items.length > 0 ? (
        <p className="pb-32 text-center text-sm text-text-muted">{t('saved.end')}</p>
      ) : null}
    </div>
  );
  return viewerId ? (
    <SavedOwnerScope key={viewerId} viewerId={viewerId}>
      {content}
    </SavedOwnerScope>
  ) : (
    content
  );
}
