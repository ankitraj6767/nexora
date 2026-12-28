import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { getViewer } from '@/lib/viewer';
import { PostCard } from '../PostCard';
import { UnsaveButton } from './UnsaveButton';
import { SavedOwnerScope } from './SavedOwnerScope';
import { SavedCollectionRenameScope } from './SavedCollectionRenameScope';
import { SavedPostFilingScope } from './SavedPostFilingScope';
import { readSavedPage, savedOwner, type SavedCollection } from '@/lib/saved-page';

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
  const [t, viewer] = await Promise.all([getT(), getViewer().catch(() => null)]);
  const viewerId =
    viewer?.kind === 'signed-in' && savedOwner(viewer.me?.userId) ? viewer.me.userId : undefined;
  const read = await readSavedPage(viewerId, requestedCollection, requestedCursor);
  const page = read.kind === 'ready' ? read.page : null;
  const collections = read.kind === 'ready' ? read.collections : [];
  const collection = read.kind === 'ready' ? read.collection : undefined;
  const unsorted = collection === '';
  const all = collection === undefined;
  const error =
    read.kind === 'ready'
      ? null
      : t(read.kind === 'invalid-cursor' ? 'saved.invalidCursor' : 'saved.loadError');
  const recovery = read.kind === 'ready' ? null : read.recovery;

  // Keep the explicit Unsorted filter visible on a verified default page, including an empty one.
  const namedCollections = collections.filter(
    (c): c is SavedCollection & { name: string } => c.name !== null,
  );

  const defaultCollection = collections.find((c) => c.isDefault === true && c.name == null);
  const showCollections = namedCollections.length > 0 || (unsorted && page !== null);

  const nextHref = page?.nextCursor
    ? `/saved?${new URLSearchParams({
        ...(collection !== undefined ? { collection } : {}),
        cursor: page.nextCursor,
      }).toString()}`
    : null;

  const listContent = (
    <div className="space-y-16">
      {showCollections ? (
        <>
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
                  <span className="text-text-subtle">
                    {' '}
                    {t('saved.collectionCount', { count: defaultCollection.count })}
                  </span>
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
                {c.name}{' '}
                <span className="text-text-subtle">
                  {t('saved.collectionCount', { count: c.count })}
                </span>
              </Link>
            ))}
          </nav>
          <p className="text-xs text-text-muted">{t('saved.collectionCountHint')}</p>
        </>
      ) : null}

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          {recovery ? (
            // An ordinary GET reloads the verified scope rather than reusing failed Flight data.
            <a href={recovery.href} className="nx-btn-secondary mt-16">
              {t(
                read.kind === 'invalid-cursor'
                  ? 'saved.firstPage'
                  : recovery.kind === 'review-all'
                    ? 'saved.reviewAll'
                    : 'common.retry',
              )}
            </a>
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
              {viewerId ? (
                <SavedPostFilingScope
                  key={`${viewerId}:${post.id}`}
                  viewerId={viewerId}
                  postId={post.id}
                  names={namedCollections.map((row) => row.name)}
                >
                  <PostCard post={post} />
                  <div className="flex justify-end px-4">
                    <UnsaveButton
                      key={`${viewerId}:${post.id}`}
                      postId={post.id}
                      viewerId={viewerId}
                    />
                  </div>
                </SavedPostFilingScope>
              ) : null}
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
  const content = (
    <div className="space-y-16">
      <header>
        <h1 className="text-xl">{t('saved.title')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('saved.lead')}</p>
      </header>
      {read.kind === 'ready' && viewerId && collection ? (
        <SavedCollectionRenameScope
          key={`${viewerId}:${collection}`}
          viewerId={viewerId}
          from={collection}
          names={namedCollections.map((row) => row.name)}
        >
          {listContent}
        </SavedCollectionRenameScope>
      ) : (
        listContent
      )}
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
