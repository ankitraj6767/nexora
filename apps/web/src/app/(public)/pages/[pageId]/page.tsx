import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';
import { api, ApiError } from '@/lib/api';
import { absoluteTime } from '@/lib/format';
import type { PageView } from '@/lib/types';
import { loadPageTimeline, InvalidPageTimelineCursor, pageTimelineHref } from '@/lib/page-timeline';
import { PageTimelineRetry } from './PageTimelineRetry';
import { getViewer } from '@/lib/viewer';
import { readViewerMetadata } from '@/lib/viewer-metadata';
import { NOINDEX, absoluteUrl, describe, publicMetadata } from '@/lib/seo';
import { getT } from '@/i18n/server';
import { JsonLd } from '@/app/JsonLd';
import { Avatar } from '@/app/(app)/Avatar';
import { PostCard } from '@/app/(app)/PostCard';
import {
  FollowPageButton,
  PageFollowerCount,
  PageFollowScope,
} from '@/app/(app)/pages/FollowPageButton';
import { PAGE_CTA_LABELS, ctaHref, mailtoHref, telHref } from '@/lib/page-contact';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZE = 20;

/**
 * The page, by id or by slug.
 *
 * Both forms reach this route: lists link by id, and a post's byline (`lib/byline.ts`) links by slug because
 * `PostView.authorPage` is what it has. The slug form used to 400 here — the route passed it straight to
 * `GET /pages/{pageId}`, which takes a UUID — so every "published by a page" byline was a dead link. The
 * canonical URL is always the id form, so the two addresses never compete in an index.
 */
function pagePath(idOrSlug: string): string {
  return UUID.test(idOrSlug)
    ? `/api/v1/pages/${idOrSlug}`
    : `/api/v1/pages/by-slug/${encodeURIComponent(idOrSlug)}`;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ pageId: string }>;
}): Promise<Metadata> {
  const { pageId } = await params;
  const t = await getT();
  // An authenticated denial is not an anonymous crawler. Require the same visible page
  // identity before using its public anonymous projection for title/description/canonical.
  const { publicRecord: page } = await readViewerMetadata(
    (anonymous) => api<PageView>(pagePath(pageId), { anonymous }),
    (record) => record.id,
  );
  if (page?.state !== 'PUBLISHED') {
    return { title: t('post.page'), robots: NOINDEX };
  }
  // A published page is public by definition and is indexable.
  return publicMetadata({
    title: t('pages.metaTitle', { name: page.name, brand: brand.name }),
    description: describe(page.description) ?? `${page.name} · ${page.category}`,
    path: `/pages/${page.id}`,
    indexable: true,
  });
}

/**
 * A page's public profile.
 *
 * A shared link to a published page opens without an account. A draft returns 404 — indistinguishable
 * from a slug nobody has claimed, which is deliberate so an unlaunched brand cannot be confirmed by
 * probing. Role holders get a note pointing at Creator Studio, where the page is actually managed.
 */
export default async function PageDetail({
  params,
  searchParams,
}: {
  params: Promise<{ pageId: string }>;
  searchParams: Promise<{ before?: string | string[]; cursor?: string | string[] }>;
}) {
  const { pageId } = await params;
  const { before, cursor } = await searchParams;
  const [viewer, t] = await Promise.all([getViewer(), getT()]);
  const anonymous = viewer.kind !== 'signed-in';

  let page: PageView;
  try {
    page = await api<PageView>(pagePath(pageId), { anonymous });
  } catch (caught) {
    if (
      (caught instanceof ApiError && caught.status === 404) ||
      (caught instanceof ApiError && caught.status === 400)
    ) {
      notFound();
    }
    throw caught;
  }
  if (anonymous && page.state !== 'PUBLISHED') {
    notFound();
  }

  const timeline =
    page.state === 'PUBLISHED'
      ? await loadPageTimeline(page, anonymous, before, cursor, PAGE_SIZE).then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({
            ok: false as const,
            invalid: error instanceof InvalidPageTimelineCursor,
          }),
        )
      : null;

  const isRoleHolder = Boolean(page.viewerRole);
  const isAdmin = page.viewerRole === 'ADMIN' || page.viewerRole === 'OWNER';
  // Null when the button cannot be rendered honestly (see ctaHref): no button rather than a dead one.
  const cta = ctaHref(page);
  const hasContact = [
    page.contactPhone,
    page.contactEmail,
    page.contactAddress,
    page.websiteUrl,
  ].some(Boolean);

  const structured =
    anonymous && page.state === 'PUBLISHED'
      ? {
          '@context': 'https://schema.org',
          '@type': 'Organization',
          name: page.name,
          url: absoluteUrl(`/pages/${page.id}`),
          ...(page.description ? { description: page.description } : {}),
          ...(page.websiteUrl ? { sameAs: [page.websiteUrl] } : {}),
          ...(page.category ? { knowsAbout: page.category } : {}),
        }
      : null;

  return (
    <div className="space-y-16">
      {structured ? <JsonLd data={structured} /> : null}
      <PageFollowScope
        key={JSON.stringify([
          page.id,
          viewer.kind === 'signed-in' ? viewer.me.userId : null,
          isRoleHolder,
        ])}
        pageId={page.id}
        viewerId={viewer.kind === 'signed-in' ? viewer.me.userId : undefined}
        following={page.viewerFollows}
        followerCount={page.followerCount}
      >
        <article className="nx-card overflow-hidden">
          {/* Cover strip: a tinted band, since a page's cover has no rendition on this read. */}
          <div className="h-32 bg-accent-subtle" aria-hidden="true" />

          <div className="p-16">
            <div className="flex items-start justify-between gap-12">
              <div className="flex min-w-0 items-center gap-12">
                <Avatar displayName={page.name} size="lg" />
                <div className="min-w-0">
                  <h1 className="flex items-center gap-6 text-xl">
                    {page.name}
                    {page.verified ? (
                      <span className="text-accent" title={t('common.verifiedPage')}>
                        <span aria-hidden="true">✓</span>
                        <span className="sr-only">{t('common.verifiedPage')}</span>
                      </span>
                    ) : null}
                  </h1>
                  <p className="text-sm text-text-muted">
                    {page.category}
                    <PageFollowerCount />
                  </p>
                </div>
              </div>

              {anonymous ? (
                <Link href="/login" className="nx-btn-secondary">
                  {t('public.signInToFollow')}
                </Link>
              ) : isRoleHolder ? (
                <span className="nx-btn-secondary pointer-events-none">{t('pages.youManage')}</span>
              ) : (
                <FollowPageButton />
              )}
            </div>

            {page.description ? (
              <p className="mt-16 whitespace-pre-wrap text-sm text-text">{page.description}</p>
            ) : null}
            {/*
            The call to action, as a real link. External targets open in a new tab without handing the page a
            referrer or an opener, and nofollow because the destination is the page owner's claim, not ours.
          */}
            {cta ? (
              <div className="mt-16">
                <a
                  href={cta.href}
                  className="nx-btn-primary"
                  {...(cta.external
                    ? {
                        target: '_blank',
                        rel: 'noopener noreferrer nofollow',
                        'aria-label': t('pages.ctaOpensNewTab', {
                          label: t(PAGE_CTA_LABELS[cta.type]),
                        }),
                      }
                    : {})}
                >
                  {t(PAGE_CTA_LABELS[cta.type])}
                </a>
              </div>
            ) : null}

            <dl className="mt-16 grid gap-8 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-text-subtle">
                  {t('pages.onBrandSince', { brand: brand.name })}
                </dt>
                <dd>{absoluteTime(page.createdAt)}</dd>
              </div>
            </dl>

            {isRoleHolder ? (
              <>
                {/* Only the tools this role can use: settings and roles are admin-only, insights any role. */}
                <nav
                  aria-label={t('pages.manage.nav')}
                  className="mt-16 flex flex-wrap gap-8 border-t border-border pt-16"
                >
                  {isAdmin ? (
                    <Link href={`/pages/${page.id}/edit`} className="nx-btn-ghost px-12 text-xs">
                      {t('pages.manage.edit')}
                    </Link>
                  ) : null}
                  {isAdmin ? (
                    <Link href={`/pages/${page.id}/roles`} className="nx-btn-ghost px-12 text-xs">
                      {t('pages.manage.roles')}
                    </Link>
                  ) : null}
                  {viewer.kind === 'signed-in' && page.viewerRole === 'ADMIN' ? (
                    <Link
                      href={`/pages/${page.id}/publication`}
                      className="nx-btn-ghost px-12 text-xs"
                    >
                      {t('pages.manage.publication')}
                    </Link>
                  ) : null}
                  {viewer.kind === 'signed-in' && page.viewerRole === 'ADMIN' ? (
                    <Link
                      href={`/pages/${page.id}/verification`}
                      className="nx-btn-ghost px-12 text-xs"
                    >
                      {t('pages.manage.verification')}
                    </Link>
                  ) : null}
                  <Link href={`/pages/${page.id}/insights`} className="nx-btn-ghost px-12 text-xs">
                    {t('pages.manage.insights')}
                  </Link>
                </nav>
                <p className="mt-8 text-xs text-text-muted">{t('pages.studioNote')}</p>
              </>
            ) : null}
          </div>
        </article>
      </PageFollowScope>
      {hasContact ? (
        <section aria-labelledby="page-contact" className="nx-card p-16">
          <h2 id="page-contact" className="text-base font-semibold text-text">
            {t('pages.contactCard.title')}
          </h2>
          <dl className="mt-12 grid gap-12 text-sm sm:grid-cols-2">
            {page.contactPhone ? (
              <div>
                <dt className="text-text-subtle">{t('pages.contactCard.phone')}</dt>
                <dd>
                  <a
                    href={telHref(page.contactPhone)}
                    className="nx-focusable rounded-sm text-accent-text hover:underline"
                  >
                    <bdi>{page.contactPhone}</bdi>
                  </a>
                </dd>
              </div>
            ) : null}
            {page.contactEmail ? (
              <div className="min-w-0">
                <dt className="text-text-subtle">{t('pages.contactCard.email')}</dt>
                <dd className="truncate">
                  <a
                    href={mailtoHref(page.contactEmail)}
                    className="nx-focusable rounded-sm text-accent-text hover:underline"
                  >
                    {page.contactEmail}
                  </a>
                </dd>
              </div>
            ) : null}
            {page.contactAddress ? (
              <div className="sm:col-span-2">
                <dt className="text-text-subtle">{t('pages.contactCard.address')}</dt>
                <dd className="whitespace-pre-wrap break-words text-text">{page.contactAddress}</dd>
              </div>
            ) : null}
            {page.websiteUrl ? (
              <div className="min-w-0">
                <dt className="text-text-subtle">{t('pages.contactCard.website')}</dt>
                <dd className="truncate">
                  <a
                    href={page.websiteUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="nx-focusable rounded-sm text-accent-text hover:underline"
                  >
                    {page.websiteUrl}
                  </a>
                </dd>
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}

      <section aria-labelledby="page-posts" className="space-y-16">
        <h2 id="page-posts" className="text-base font-semibold text-text">
          {t('search.posts')}
        </h2>
        {timeline === null ? (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            {t('pages.timelineUnpublished')}
          </p>
        ) : !timeline.ok ? (
          <div role="alert" className="nx-card p-24 text-center">
            <p className="text-sm text-text">
              {t(timeline.invalid ? 'pages.timelineInvalidCursor' : 'pages.timelineUnavailable')}
            </p>
            {timeline.invalid ? (
              <a href={pageTimelineHref(page.id)} className="nx-btn-secondary mt-16">
                {t('pages.timelineLatest')}
              </a>
            ) : (
              <PageTimelineRetry label={t('common.retry')} />
            )}
          </div>
        ) : (
          <>
            {timeline.value.items.length === 0 ? (
              <p className="nx-card p-24 text-center text-sm text-text-muted">
                {t(
                  timeline.value.older && !timeline.value.legacy && !timeline.value.next
                    ? 'common.endOfList'
                    : 'pages.timelineEmpty',
                )}
              </p>
            ) : (
              <ul className="space-y-16">
                {timeline.value.items.map((post) => (
                  <li key={post.id} data-page-post-id={post.id}>
                    <PostCard post={post} interactive={!anonymous} />
                  </li>
                ))}
              </ul>
            )}
            {timeline.value.legacy ? (
              <p className="text-xs text-text-muted">{t('pages.timelineLegacy')}</p>
            ) : null}
            {timeline.value.next || timeline.value.older ? (
              <nav
                aria-label={t('pages.timelineNavigation')}
                className="flex flex-wrap justify-center gap-8"
              >
                {timeline.value.older ? (
                  <a href={pageTimelineHref(page.id)} className="nx-btn-secondary">
                    {t('pages.timelineLatest')}
                  </a>
                ) : null}
                {timeline.value.next ? (
                  <a
                    href={pageTimelineHref(page.id, timeline.value.next)}
                    className="nx-btn-secondary"
                  >
                    {t('common.showOlder')}
                  </a>
                ) : null}
              </nav>
            ) : null}
          </>
        )}
      </section>

      {anonymous ? null : (
        <div>
          <Link href="/pages" className="nx-btn-ghost px-12 text-sm">
            <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
              ←
            </span>{' '}
            {t('pages.allPages')}
          </Link>
        </div>
      )}
    </div>
  );
}
