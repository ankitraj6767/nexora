/**
 * The `<sitemapindex>` document served at `/sitemap.xml` (see `app/sitemap.xml/route.ts`).
 *
 * Pure so it can be unit-tested: given the shard ids and a way to make an absolute URL, it returns the XML.
 * No `<lastmod>`: a shard's freshness is a property of its entries, and a made-up index date would tell
 * crawlers something untrue.
 */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function sitemapIndexXml(
  shardIds: readonly string[],
  absolute: (path: string) => string,
): string {
  const entries = shardIds.map(
    (id) =>
      `  <sitemap><loc>${escapeXml(absolute(`/sitemap/${encodeURIComponent(id)}.xml`))}</loc></sitemap>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    '</sitemapindex>',
    '',
  ].join('\n');
}
