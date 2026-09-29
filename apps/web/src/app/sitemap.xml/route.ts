import { absoluteUrl } from '@/lib/seo';
import { sitemapIndexXml } from '@/lib/sitemap-index';
import { generateSitemaps } from '../sitemap';

/**
 * `/sitemap.xml`: the sitemap index.
 *
 * `app/sitemap.ts` shards the sitemap with `generateSitemaps`, and once that exists Next serves only the
 * shards (`/sitemap/<id>.xml`) — it does not generate an index. `robots.ts` advertises `/sitemap.xml`, so
 * without this handler every crawler that followed `robots.txt` got a 404 and found none of the shards.
 *
 * The shard list is static, so this makes no API call and cannot fail on an API outage; each shard applies
 * its own privacy and indexability rules when it is fetched. Dynamic rather than static because the site
 * origin comes from runtime configuration, not from the build.
 */
export const dynamic = 'force-dynamic';

export function GET(): Response {
  const xml = sitemapIndexXml(
    generateSitemaps().map(({ id }) => id),
    absoluteUrl,
  );
  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
