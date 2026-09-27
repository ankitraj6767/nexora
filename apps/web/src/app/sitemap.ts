import type { MetadataRoute } from 'next';
import { brand } from '@nexora/design-tokens';
import { api } from '@/lib/api';
import { absoluteUrl, postIndexable, profileIndexable } from '@/lib/seo';
import type { CommunityView, EventView, Page, PageView, PostView, ProfileView } from '@/lib/types';

/**
 * `sitemap.xml`: the static public pages, plus public content from sources that are public by construction.
 *
 * <h2>Every dynamic source is an anonymous read</h2>
 * `GET /posts/public`, `/communities`, `/events` and `/pages` are each called with no credentials, so the
 * server's own anonymous gate decides what exists here — a sitemap built with anybody's session would list
 * things only that person may see. On top of that, each entry is filtered by the same indexability rule its
 * page uses (`lib/seo.ts`), so the sitemap never lists a URL whose page says `noindex`:
 *
 *   - posts: PUBLIC, and the author is known to be indexable (or it is a page's post);
 *   - profiles: only authors whose profile says `indexable: true`;
 *   - communities: PUBLIC and not quarantined;
 *   - events: PUBLIC and still scheduled;
 *   - pages: PUBLISHED.
 *
 * <h2>Bounded</h2>
 * Recent public posts are paged by the `before` cursor (the oldest `createdAt` seen), at most
 * `MAX_POST_PAGES` pages of `PAGE_SIZE`. That keeps a sitemap request to a few dozen API calls however large
 * the platform gets; a sitemap index split by date is the answer at real scale, not a longer loop here.
 * Author profiles are looked up once each, and at most `MAX_AUTHORS` of them.
 */
export const dynamic = 'force-dynamic';

const PAGE_SIZE = 50;
const MAX_POST_PAGES = 10;
const MAX_AUTHORS = 200;
const MAX_LISTED = 200;

async function recentPublicPosts(): Promise<PostView[]> {
  const posts: PostView[] = [];
  let before: string | undefined;
  for (let page = 0; page < MAX_POST_PAGES; page += 1) {
    const batch = await api<PostView[]>(
      `/api/v1/posts/public?limit=${PAGE_SIZE}${before ? `&before=${encodeURIComponent(before)}` : ''}`,
      { anonymous: true },
    ).catch(() => [] as PostView[]);
    if (batch.length === 0) {
      break;
    }
    posts.push(...batch);
    const oldest = batch[batch.length - 1]?.createdAt;
    if (!oldest || oldest === before) {
      break;
    }
    before = oldest;
  }
  return posts;
}

async function cursorPages<T>(path: string, limit: number): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | undefined;
  while (items.length < limit) {
    const page = await api<Page<T>>(
      `${path}?limit=${PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      { anonymous: true },
    ).catch(() => null);
    if (!page || page.items.length === 0) {
      break;
    }
    items.push(...page.items);
    if (!page.nextCursor || page.nextCursor === cursor) {
      break;
    }
    cursor = page.nextCursor;
  }
  return items.slice(0, limit);
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [
    { url: absoluteUrl('/'), changeFrequency: 'weekly', priority: 1 },
  ];
  if (brand.legal.published) {
    entries.push(
      { url: absoluteUrl(brand.legal.termsPath), changeFrequency: 'yearly', priority: 0.2 },
      { url: absoluteUrl(brand.legal.privacyPath), changeFrequency: 'yearly', priority: 0.2 },
    );
  }

  const [posts, communities, events, pages] = await Promise.all([
    recentPublicPosts(),
    cursorPages<CommunityView>('/api/v1/communities', MAX_LISTED),
    cursorPages<EventView>('/api/v1/events', MAX_LISTED),
    cursorPages<PageView>('/api/v1/pages', MAX_LISTED),
  ]);

  // One anonymous profile read per distinct author, to learn whether they opted into search.
  const handles = [...new Set(posts.map((post) => post.authorHandle).filter(Boolean))].slice(
    0,
    MAX_AUTHORS,
  ) as string[];
  const authors = new Map<string, ProfileView | null>(
    await Promise.all(
      handles.map(
        async (handle) =>
          [
            handle,
            await api<ProfileView>(`/api/v1/users/${encodeURIComponent(handle)}`, {
              anonymous: true,
            }).catch(() => null),
          ] as const,
      ),
    ),
  );

  for (const [handle, profile] of authors) {
    if (profile && profileIndexable(profile)) {
      entries.push({
        url: absoluteUrl(`/u/${profile.handle ?? handle}`),
        changeFrequency: 'daily',
      });
    }
  }
  for (const post of posts) {
    const author = post.authorHandle ? authors.get(post.authorHandle) : null;
    if (postIndexable(post, author)) {
      entries.push({
        url: absoluteUrl(`/p/${post.id}`),
        lastModified: post.editedAt ?? post.createdAt,
        changeFrequency: 'weekly',
      });
    }
  }
  for (const community of communities) {
    if (community.visibility === 'PUBLIC' && !community.quarantined) {
      entries.push({ url: absoluteUrl(`/c/${community.slug}`), changeFrequency: 'daily' });
    }
  }
  for (const event of events) {
    if (event.visibility === 'PUBLIC' && event.state === 'SCHEDULED') {
      entries.push({ url: absoluteUrl(`/e/${event.id}`), changeFrequency: 'daily' });
    }
  }
  for (const page of pages) {
    if (page.state === 'PUBLISHED') {
      entries.push({ url: absoluteUrl(`/pages/${page.id}`), changeFrequency: 'weekly' });
    }
  }
  return entries;
}
