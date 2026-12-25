import type { MetadataRoute } from 'next';
import { brand } from '@nexora/design-tokens';
import { api } from '@/lib/api';
import { absoluteUrl, postIndexable, profileIndexable } from '@/lib/seo';
import type {
  CommunityView,
  EventView,
  Page,
  PageView,
  PostView,
  ProfileView,
  TransparencyReportSummary,
} from '@/lib/types';
/**
 * The sitemap, sharded by source: `/sitemap/<shard>.xml`, one file per kind of public content.
 *
 * <h2>Why shards</h2>
 * One file meant one request fanning out to every source at once — posts, their authors' profiles, and four
 * listings — so the slowest source decided whether the whole sitemap rendered, and every source shared one
 * budget. `generateSitemaps` gives each source its own file and its own bounded budget, and a crawler that
 * fetches one shard pays only for that shard. The shard list is static (no API call), so `next build` never
 * needs the API to enumerate it.
 *
 * <h2>Every dynamic source is an anonymous read</h2>
 * `GET /posts/public`, `/communities`, `/events`, `/pages` and `/transparency/reports` are each called with
 * no credentials, so the server's own anonymous gate decides what exists here — a sitemap built with
 * anybody's session would list things only that person may see. On top of that, each entry is filtered by
 * the same indexability rule its page uses (`lib/seo.ts`), so no shard lists a URL whose page says
 * `noindex`:
 *
 *   - posts: PUBLIC, and the author is known to be indexable (or it is a page's post);
 *   - profiles: only authors whose profile says `indexable: true`;
 *   - communities: PUBLIC and not quarantined;
 *   - events: PUBLIC and still scheduled;
 *   - pages: PUBLISHED;
 *   - transparency reports: published ones only, which is all the public route ever lists.
 *
 * Splitting changed none of those rules. The posts and profiles shards both resolve authors the same way
 * (`recentAuthors`), so a post is never listed on the strength of an author the profiles shard would refuse.
 *
 * <h2>Bounded, cursor-paged</h2>
 * Recent public posts are paged by the `before` cursor (the oldest `createdAt` seen), at most
 * `MAX_POST_PAGES` pages of `PAGE_SIZE`; the listings follow their `nextCursor` up to `MAX_LISTED`. Author
 * profiles are looked up once each, at most `MAX_AUTHORS` of them. A shard request is therefore a few dozen
 * API calls at most however large the platform gets. Splitting posts further by date is the next step at
 * real scale, and the shard ids leave room for it.
 *
 * <h2>The index</h2>
 * Next 15 serves only the shards (`/sitemap/<id>.xml`) once `generateSitemaps` exists; it does not generate
 * `/sitemap.xml` or a `<sitemapindex>`. `robots.ts` points crawlers at `/sitemap.xml`, which is served by its
 * own route handler (`app/sitemap.xml/route.ts`) listing `generateSitemaps()` as a `<sitemapindex>`.
 */
export const dynamic = 'force-dynamic';
const PAGE_SIZE = 50;
const MAX_POST_PAGES = 10;
const MAX_AUTHORS = 200;
const MAX_LISTED = 200;
/** Every shard, in the order the index lists them. */
const SITEMAP_SHARDS = [
  'static',
  'posts',
  'profiles',
  'communities',
  'events',
  'pages',
  'transparency',
] as const;
type SitemapEntry = MetadataRoute.Sitemap[number];
type Shard = (typeof SITEMAP_SHARDS)[number];
function isShard(value: unknown): value is Shard {
  return typeof value === 'string' && (SITEMAP_SHARDS as readonly string[]).includes(value);
}
export function generateSitemaps(): { id: Shard }[] {
  return SITEMAP_SHARDS.map((id) => ({ id }));
}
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
/**
 * Recent public posts and, for each distinct author, the anonymous profile read that says whether they
 * opted into search. Shared by the posts and profiles shards so both apply the identical author rule.
 */
async function recentAuthors(): Promise<{
  posts: PostView[];
  authors: Map<string, ProfileView | null>;
}> {
  const posts = await recentPublicPosts();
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
  return { posts, authors };
}
function staticEntries(): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [
    { url: absoluteUrl('/'), changeFrequency: 'weekly', priority: 1 },
    { url: absoluteUrl('/transparency'), changeFrequency: 'monthly', priority: 0.3 },
    { url: absoluteUrl('/account-deletion'), changeFrequency: 'yearly', priority: 0.2 },
  ];
  if (brand.legal.published) {
    entries.push(
      { url: absoluteUrl(brand.legal.termsPath), changeFrequency: 'yearly', priority: 0.2 },
      { url: absoluteUrl(brand.legal.privacyPath), changeFrequency: 'yearly', priority: 0.2 },
    );
  }
  return entries;
}
async function postEntries(): Promise<MetadataRoute.Sitemap> {
  const { posts, authors } = await recentAuthors();
  const entries: MetadataRoute.Sitemap = [];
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
  return entries;
}
async function profileEntries(): Promise<MetadataRoute.Sitemap> {
  const { authors } = await recentAuthors();
  const entries: MetadataRoute.Sitemap = [];
  for (const [handle, profile] of authors) {
    if (profile && profileIndexable(profile)) {
      entries.push({
        url: absoluteUrl(`/u/${profile.handle ?? handle}`),
        changeFrequency: 'daily',
      });
    }
  }
  return entries;
}
async function communityEntries(): Promise<MetadataRoute.Sitemap> {
  const communities = await cursorPages<CommunityView>('/api/v1/communities', MAX_LISTED);
  return communities
    .filter((community) => community.visibility === 'PUBLIC' && !community.quarantined)
    .map(
      (community): SitemapEntry => ({
        url: absoluteUrl(`/c/${community.slug}`),
        changeFrequency: 'daily',
      }),
    );
}
async function eventEntries(): Promise<MetadataRoute.Sitemap> {
  const events = await cursorPages<EventView>('/api/v1/events', MAX_LISTED);
  return events
    .filter((event) => event.visibility === 'PUBLIC' && event.state === 'SCHEDULED')
    .map(
      (event): SitemapEntry => ({ url: absoluteUrl(`/e/${event.id}`), changeFrequency: 'daily' }),
    );
}
async function pageEntries(): Promise<MetadataRoute.Sitemap> {
  const pages = await cursorPages<PageView>('/api/v1/pages', MAX_LISTED);
  return pages
    .filter((page) => page.state === 'PUBLISHED')
    .map(
      (page): SitemapEntry => ({
        url: absoluteUrl(`/pages/${page.id}`),
        changeFrequency: 'weekly',
      }),
    );
}
async function transparencyEntries(): Promise<MetadataRoute.Sitemap> {
  // Published only, by construction: the public route never lists a draft.
  const reports = await cursorPages<TransparencyReportSummary>(
    '/api/v1/transparency/reports',
    MAX_LISTED,
  );
  return reports.map(
    (report): SitemapEntry => ({
      url: absoluteUrl(`/transparency/${report.id}`),
      lastModified: report.publishedAt,
      changeFrequency: 'yearly',
    }),
  );
}
const SHARDS: Record<Shard, () => MetadataRoute.Sitemap | Promise<MetadataRoute.Sitemap>> = {
  static: staticEntries,
  posts: postEntries,
  profiles: profileEntries,
  communities: communityEntries,
  events: eventEntries,
  pages: pageEntries,
  transparency: transparencyEntries,
};
/**
 * One shard. Next passes the id from the URL (`/sitemap/posts.xml` → `posts`); anything that is not a
 * known shard is an empty `<urlset>` rather than an error, so a guessed URL costs no API calls.
 */
export default async function sitemap({
  id,
}: {
  id?: string | number;
}): Promise<MetadataRoute.Sitemap> {
  const shard = String(id);
  return isShard(shard) ? SHARDS[shard]() : [];
}
