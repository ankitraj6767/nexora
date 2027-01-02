import Link from 'next/link';
import type { CommunityView } from '@/lib/types';
import { getT } from '@/i18n/server';
import {
  roleLabel,
  viewerStanding,
  visibilityExplanation,
  visibilityLabel,
} from '@/lib/communities';
import { Avatar } from '../Avatar';

/**
 * One community, as a row.
 *
 * <h2>What is deliberately not shown</h2>
 * `postCount`. It is a real field on `CommunityView` and it is `0` for every community in existence, because
 * posting into a community is not wired — `posts_post.community_id` is in the schema and nothing writes it.
 * Rendering "0 posts" on every card would read as "this community is dead" rather than "this product has no
 * community posts yet", which is a lie about the community rather than about us.
 *
 * <h2>Why the visibility badge carries a `title`</h2>
 * "Private" and "Restricted" both sound like "you need permission" and mean quite different things here: private
 * communities are invisible to non-members, restricted ones publish their shell and hide their contents. The
 * badge is short enough to scan and the tooltip carries the sentence that makes it accurate.
 */
export async function CommunityCard({
  community,
  categoryHref,
}: {
  community: CommunityView;
  categoryHref?: string;
}) {
  const t = await getT();
  const standing = viewerStanding(community);
  const role = roleLabel(community.viewerRole);

  return (
    <div className="flex items-start gap-12 p-12">
      <Link
        href={`/c/${community.slug}`}
        className="nx-focusable rounded-full"
        tabIndex={-1}
        aria-hidden="true"
      >
        <Avatar displayName={community.name} size="md" />
      </Link>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-6">
          <Link
            href={`/c/${community.slug}`}
            className="nx-focusable truncate rounded-sm text-sm font-semibold text-text hover:underline"
          >
            {community.name}
          </Link>

          <span
            title={visibilityExplanation(community.visibility)}
            className="shrink-0 rounded-full border border-border px-6 text-2xs font-medium text-text-muted"
          >
            {visibilityLabel(community.visibility)}
          </span>

          {role ? (
            <span className="shrink-0 rounded-full bg-accent-subtle px-6 text-2xs font-semibold text-accent-text">
              {role}
            </span>
          ) : null}

          {/*
            Quarantine is surfaced rather than hidden. A quarantined community stays readable by its members —
            that is the difference between quarantine and deletion, and it matters because the members are often
            the ones who reported it. Saying nothing would leave them wondering why joining is refused.
          */}
          {community.quarantined ? (
            <span
              title={t('communities.quarantineTitle')}
              className="shrink-0 rounded-full bg-warning-subtle px-6 text-2xs font-semibold text-warning"
            >
              {t('communities.underReview')}
            </span>
          ) : null}

          {standing === 'pending' ? (
            <span className="shrink-0 text-2xs text-text-subtle">
              {t('communities.requestWaiting')}
            </span>
          ) : null}

          {standing === 'banned' ? (
            <span className="shrink-0 rounded-full bg-danger-subtle px-6 text-2xs font-semibold text-danger">
              {t('communities.banned')}
            </span>
          ) : null}
        </div>

        <p className="mt-2 text-xs text-text-muted">
          @{community.slug}
          <span aria-hidden="true"> · </span>
          {t('common.members', { count: community.memberCount })}
          {community.category ? (
            <>
              <span aria-hidden="true"> · </span>
              {categoryHref ? (
                <a
                  href={categoryHref}
                  aria-label={t('communities.browseCategory', { category: community.category })}
                  className="nx-focusable inline-flex min-h-tap items-center rounded-sm text-accent-text underline"
                >
                  {community.category}
                </a>
              ) : (
                community.category
              )}
            </>
          ) : null}
        </p>

        {community.description ? (
          <p className="mt-6 line-clamp-2 text-xs text-text">{community.description}</p>
        ) : null}
      </div>
    </div>
  );
}
