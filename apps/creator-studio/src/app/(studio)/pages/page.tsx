import type { Metadata } from 'next';
import Link from 'next/link';
import { compactCount, relativeTime } from '@/lib/format';
import { MANAGED_PAGE_LIMIT } from '@/lib/audience-summary';
import {
  PageHeader,
  EmptyState,
  AccessNotice,
  ErrorNote,
  PageStatePill,
  VerifiedBadge,
} from '@/components/ui';
import { readOwnManagedPages } from './managed-pages-read';

export const metadata: Metadata = { title: 'Pages' };

/**
 * The pages a creator or business administers.
 *
 * `GET /pages/mine` returns a `Page<PageView>` envelope and includes drafts, which is the point of the
 * surface — a draft is invisible everywhere else. A 403 here means the account holds no page role at
 * all, which is rendered as an access notice rather than an empty list, because "you cannot create
 * pages" and "you have no pages" are different facts.
 */
export default async function PagesPage() {
  const response = await readOwnManagedPages();
  if (response.status !== 'ready')
    return (
      <>
        <PageHeader title="Pages" />
        {response.status === 'denied' ? (
          <AccessNotice what="pages" />
        ) : (
          <ErrorNote message="Your managed pages could not be confirmed. Try again." />
        )}
      </>
    );
  const pages = response.value;

  return (
    <>
      <PageHeader
        title="Pages"
        description="Business and creator pages you manage."
        action={
          <Link href="/pages/new" className="nx-btn-primary">
            Create page
          </Link>
        }
      />

      {pages.length >= MANAGED_PAGE_LIMIT ? (
        <p className="mb-12 text-xs text-text-subtle">
          Showing up to {MANAGED_PAGE_LIMIT} pages returned by the bounded management API.
        </p>
      ) : null}

      {pages.length === 0 ? (
        <EmptyState
          title="No pages yet"
          body="A page is a public presence for a business, brand or public figure — separate from your personal profile."
          action={
            <Link href="/pages/new" className="nx-btn-primary">
              Create your first page
            </Link>
          }
        />
      ) : (
        <div className="grid gap-12 sm:grid-cols-2">
          {pages.map((page) => (
            <Link
              key={page.id}
              href={`/pages/${page.id}`}
              className="nx-card nx-focusable block p-16 transition-colors duration-fast hover:bg-surface-hover"
            >
              <div className="flex items-center gap-8">
                <span className="truncate text-lg font-semibold text-text">{page.name}</span>
                {page.verified ? <VerifiedBadge /> : null}
              </div>
              <div className="mt-2 text-sm text-text-muted">/{page.slug}</div>
              <div className="mt-12 flex items-center gap-12 text-sm text-text-muted">
                <PageStatePill state={page.state} />
                <span>
                  <span className="nx-num font-medium text-text">
                    {compactCount(page.followerCount)}
                  </span>{' '}
                  followers
                </span>
                <span className="ml-auto text-xs text-text-subtle">
                  {relativeTime(page.createdAt)}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
