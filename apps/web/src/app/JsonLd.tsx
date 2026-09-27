import { serializeJsonLd } from '@/lib/seo';

/**
 * Structured data for a public page. Rendered only for content that is indexable — the caller decides, and
 * passes nothing for anything else, because JSON-LD is read by exactly the crawlers `noindex` is aimed at.
 *
 * `dangerouslySetInnerHTML` is the only way to put text inside a `<script>` in React; the content is made
 * safe by `serializeJsonLd`, which escapes every character the HTML tokenizer could act on.
 */
export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}
