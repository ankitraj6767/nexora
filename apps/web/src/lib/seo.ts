import type { Metadata } from 'next';
import { brand } from '@nexora/design-tokens';

/**
 * Search and link-preview helpers for the public surfaces (brief §83).
 *
 * <h2>The rule every helper here serves</h2>
 * Only content the API returned to an *anonymous* reader as public is ever described to a crawler. The public
 * pages fetch with the viewer's own session, so a signed-in friend opening a FRIENDS post gets a page — and
 * that page must still say `noindex` and carry no description, because a link preview is a publication. So
 * indexability is decided from the content's own audience/visibility, never from "this render succeeded".
 */

/**
 * The public origin, for `metadataBase`, canonical URLs, the sitemap and JSON-LD.
 *
 * `NEXT_PUBLIC_SITE_URL` (documented in `.env.example`). Parsed defensively: a malformed value would make
 * `new URL()` throw inside the root layout's metadata, which takes every page down with it.
 */
export function siteUrl(): URL {
  const configured = process.env.NEXT_PUBLIC_SITE_URL;
  try {
    return new URL(configured && configured.trim() !== '' ? configured : 'http://localhost:3000');
  } catch {
    return new URL('http://localhost:3000');
  }
}

/** An absolute URL on the public origin. */
export function absoluteUrl(path: string): string {
  return new URL(path, siteUrl()).toString();
}

export const NOINDEX: Metadata['robots'] = { index: false, follow: false };

/** Trimmed to a preview-sized description on a word boundary, whitespace collapsed. */
export function describe(text: string | undefined | null, max = 200): string | undefined {
  const flat = text?.replace(/\s+/g, ' ').trim();
  if (!flat) {
    return undefined;
  }
  if (flat.length <= max) {
    return flat;
  }
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * Metadata for an indexable public entity: canonical, description, OpenGraph and Twitter card together, so
 * no page can set one and forget the others.
 */
export function publicMetadata({
  title,
  description,
  path,
  type = 'website',
  image,
  indexable,
  publishedTime,
  modifiedTime,
}: {
  title: string;
  description?: string;
  path: string;
  type?: 'website' | 'article' | 'profile';
  image?: string;
  indexable: boolean;
  publishedTime?: string;
  modifiedTime?: string;
}): Metadata {
  return {
    title,
    alternates: { canonical: path },
    ...(indexable ? {} : { robots: NOINDEX }),
    ...(description ? { description } : {}),
    openGraph: {
      title,
      url: path,
      siteName: brand.name,
      type,
      ...(description ? { description } : {}),
      ...(image ? { images: [{ url: image }] } : {}),
      ...(type === 'article' && publishedTime ? { publishedTime } : {}),
      ...(type === 'article' && modifiedTime ? { modifiedTime } : {}),
    },
    twitter: {
      card: image ? 'summary_large_image' : 'summary',
      title,
      ...(description ? { description } : {}),
      ...(image ? { images: [image] } : {}),
    },
  };
}

/**
 * Serialises JSON-LD for a `<script type="application/ld+json">`.
 *
 * `JSON.stringify` alone is not safe inside a script element: a post body containing `</script>` closes the
 * element and whatever follows is parsed as HTML — a stored XSS written by anybody who can post. Escaping
 * every `<` (and `>` and `&`, and the two line separators JavaScript treats as newlines) as a Unicode escape
 * keeps the JSON identical to a parser while giving the HTML tokenizer nothing to act on.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Whether a profile may be indexed.
 *
 * The API is gaining `ProfileView.indexable` — the account's own "let search engines find me" answer, which
 * the generated contract does not carry yet. Until it does, the field is read defensively and anything other
 * than an explicit `true` means `noindex`: being findable by a search engine is something a person opts into,
 * so the absence of an answer is a no. When the contract grows the field this keeps working unchanged.
 */
export function profileIndexable(profile: object | null | undefined): boolean {
  return (profile as { indexable?: unknown } | null | undefined)?.indexable === true;
}

/**
 * Whether a post may be indexed: it must be PUBLIC, *and* its author must be known to be indexable.
 *
 * A post inherits the author's choice conservatively. A public post by somebody who has not opted into search
 * is still readable at its URL — it is public — but it is not handed to a crawler, because indexing the
 * posts of an unindexed profile would make the profile findable through them. A page's post follows the page,
 * which is published and indexable by definition.
 */
export function postIndexable(
  post: { audience?: string; authorPage?: unknown },
  author: object | null | undefined,
): boolean {
  if (post.audience !== 'PUBLIC') {
    return false;
  }
  return Boolean(post.authorPage) || profileIndexable(author);
}
