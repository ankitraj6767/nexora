import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { compactCount, absoluteTime } from '@/lib/format';
import type { PageView } from '@/lib/types';
import { Avatar } from '../../Avatar';
import { FollowPageButton } from '../FollowPageButton';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ pageId: string }>;
}): Promise<Metadata> {
  const { pageId } = await params;
  try {
    const page = await api<PageView>(`/api/v1/pages/${pageId}`);
    // Only a published page is indexable; a draft returns 404 to anonymous callers anyway, but the
    // noindex is written out rather than inferred (brief §83).
    const published = page.state === 'PUBLISHED';
    return {
      title: `${page.name} on ${brand.name}`,
      ...(published
        ? { description: page.description?.slice(0, 200) }
        : { robots: { index: false, follow: false } }),
    };
  } catch {
    return { title: 'Page', robots: { index: false, follow: false } };
  }
}

/**
 * A page's public profile.
 *
 * A shared link to a published page opens without an account. A draft returns 404 — indistinguishable
 * from a slug nobody has claimed, which is deliberate so an unlaunched brand cannot be confirmed by
 * probing. Role holders get a link into Creator Studio, where the page is actually managed.
 */
export default async function PageDetail({ params }: { params: Promise<{ pageId: string }> }) {
  const { pageId } = await params;

  let page: PageView;
  try {
    page = await api<PageView>(`/api/v1/pages/${pageId}`);
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) {
      notFound();
    }
    throw caught;
  }

  const isRoleHolder = Boolean(page.viewerRole);

  return (
    <div className="space-y-16">
      <article className="nx-card overflow-hidden">
        {/* Cover strip. No media pipeline in the web client yet, so it is a tinted band rather than a
            broken image element. */}
        <div className="h-32 bg-accent-subtle" aria-hidden="true" />

        <div className="p-16">
          <div className="flex items-start justify-between gap-12">
            <div className="flex min-w-0 items-center gap-12">
              <Avatar displayName={page.name} size="lg" />
              <div className="min-w-0">
                <h1 className="flex items-center gap-6 text-xl">
                  {page.name}
                  {page.verified ? (
                    <span className="text-accent" title="Verified" aria-label="Verified">
                      ✓
                    </span>
                  ) : null}
                </h1>
                <p className="text-sm text-text-muted">
                  {page.category} · <span>{compactCount(page.followerCount)} followers</span>
                </p>
              </div>
            </div>

            {isRoleHolder ? (
              <span className="nx-btn-secondary pointer-events-none">You manage this</span>
            ) : (
              <FollowPageButton pageId={page.id} following={page.viewerFollows} />
            )}
          </div>

          {page.description ? (
            <p className="mt-16 whitespace-pre-wrap text-sm text-text">{page.description}</p>
          ) : null}

          <dl className="mt-16 grid gap-8 text-sm sm:grid-cols-2">
            {page.websiteUrl ? (
              <div>
                <dt className="text-text-subtle">Website</dt>
                <dd className="truncate">
                  <a
                    href={page.websiteUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="nx-focusable text-accent-text hover:underline"
                  >
                    {page.websiteUrl}
                  </a>
                </dd>
              </div>
            ) : null}
            {page.contactEmail ? (
              <div>
                <dt className="text-text-subtle">Contact</dt>
                <dd className="truncate">{page.contactEmail}</dd>
              </div>
            ) : null}
            <div>
              <dt className="text-text-subtle">On {brand.name} since</dt>
              <dd>{absoluteTime(page.createdAt)}</dd>
            </div>
          </dl>

          {isRoleHolder ? (
            <p className="mt-16 text-xs text-text-muted">
              Posting, insights and settings for this page live in Creator Studio.
            </p>
          ) : null}
        </div>
      </article>

      {/*
        A page's own posts are not yet a surface — the backend does not write `author_page_id` on
        posts — so this says so rather than rendering an empty timeline that looks broken.
      */}
      <div className="nx-card p-24 text-center text-sm text-text-muted">
        Posts published as this page will appear here. Page posting is coming soon.
      </div>

      <div>
        <Link href="/pages" className="nx-btn-ghost px-12 text-sm">
          ← All pages
        </Link>
      </div>
    </div>
  );
}
