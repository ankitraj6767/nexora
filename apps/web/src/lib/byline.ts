import type { PostView } from './types';

/**
 * Who a post is attributed to, resolved once so no component branches on it.
 *
 * A post is written either by an account or by a page, and the two carry different fields: an account has a
 * handle and links to a profile, a page has a slug and links to the page. Every surface that renders a byline
 * needs the same four answers, so they are computed here rather than in each of them.
 *
 * The reason this is a function and not three optional-chained reads at each call site is the failure mode.
 * `post.authorDisplayName` is optional on the wire, so `post.authorDisplayName.slice(0, 1)` throws and
 * `{post.authorDisplayName}` renders nothing — a byline that silently disappears on exactly the posts this
 * feature exists to show. One helper means one place that can be wrong.
 *
 * That last sentence used to end "and it is covered by a test". It was not: `apps/web` has no unit-test runner
 * at all, only Playwright, so there was nowhere for such a test to live. Corrected rather than deleted because
 * the fallback ladder here is genuinely worth pinning, and the gap is recorded in `TODO.md`.
 */
export interface Byline {
  /** What to display. Never empty. */
  name: string;
  /** Where the byline links, or null when there is nothing to link to. */
  href: string | null;
  /**
   * The secondary line: `@handle` for an account, the page's category-free slug for a page.
   *
   * Null when the server withheld it, which happens for a deleted account.
   */
  secondary: string | null;
  /** Whether the byline carries a verification badge. Only pages can today. */
  verified: boolean;
  /** True when a page published this post rather than an account. */
  isPage: boolean;
}

/**
 * The last-resort name.
 *
 * Reached when a post's author account has been deleted, or when a page was unpublished after publishing —
 * the server sends no identity in either case, deliberately. "Someone" rather than an empty string or a raw
 * id: a blank byline reads as a rendering bug, and an id reads as a leak.
 */
const UNKNOWN = 'Someone';

/**
 * Trims, and collapses "absent" and "present but blank" into `undefined`.
 *
 * Both have to mean the same thing here, and neither operator expresses that on its own. `??` only falls back
 * on null and undefined, so a display name the server sent as `""` — or as whitespace — would be accepted and
 * rendered as an empty byline, which reads as a rendering bug. `||` does handle the empty string, but on a
 * `string | undefined` it is what `@typescript-eslint/prefer-nullish-coalescing` reports, and correctly: on a
 * type that also admits `0` or `false` the same expression would be a real defect, so the rule cannot tell the
 * safe use from the unsafe one.
 *
 * Normalising first resolves it honestly rather than by choosing whichever operator the linter accepts: after
 * this, the variables genuinely are "a usable value or nothing", and `??` is then the correct operator instead
 * of merely the permitted one.
 */
function usable(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

export function postByline(post: PostView): Byline {
  if (post.authorPage) {
    const page = post.authorPage;
    const pageName = usable(page.name);
    const slug = usable(page.slug);
    return {
      name: pageName ?? UNKNOWN,
      href: `/pages/${page.slug}`,
      secondary: slug ? `@${slug}` : null,
      verified: page.verified,
      isPage: true,
    };
  }

  const name = usable(post.authorDisplayName);
  const handle = usable(post.authorHandle);

  return {
    // Falls back to the handle before falling back to UNKNOWN: an account with no display name still has a
    // handle, and "@nina" is a better byline than "Someone".
    name: name ?? (handle ? `@${handle}` : UNKNOWN),
    // Linked by handle, never by id. There is no route that takes an id, so a link built from one would 404.
    href: handle ? `/u/${handle}` : null,
    secondary: handle ? `@${handle}` : null,
    verified: false,
    isPage: false,
  };
}

/**
 * The single character an initials avatar shows.
 *
 * Upper-cased, and taken with the spread operator rather than `charAt(0)` so a name beginning with an emoji or
 * an astral-plane character yields that whole character instead of half a surrogate pair — which renders as
 * the replacement glyph.
 */
export function bylineInitial(byline: Byline): string {
  const first = [...byline.name.replace(/^@/, '')][0];
  return (first ?? '?').toUpperCase();
}
