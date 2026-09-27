import Link from 'next/link';
import type { EntitySpan } from '@/lib/types';
import { normaliseTag, tagPath } from '@/lib/hashtags';

/**
 * Renders a post body with its mentions, hashtags and links marked up.
 *
 * <h2>Why the offsets need care</h2>
 * The server reports `start` and `end` as **code-point** offsets. JavaScript strings are UTF-16, so
 * `body.slice(start, end)` is wrong the moment the text contains an emoji or any character outside
 * the BMP — the slice lands mid-surrogate and the mention renders as a broken glyph plus a stray
 * fragment. Since emoji in a social post are the rule rather than the exception, this converts to
 * an array of code points first and indexes that.
 *
 * <h2>Unresolved mentions render as text</h2>
 * A mention the target's privacy settings declined comes back with `resolved: false`. Linking it
 * anyway would hand out exactly the discoverability the setting refused, so it is plain text.
 */
export function PostBody({
  body,
  entities,
  linkTags = true,
}: {
  body: string;
  entities: EntitySpan[];
  /**
   * Whether hashtags link to `/tags/[tag]`. False for an anonymous reader: the tag page is a signed-in surface,
   * so for them a link would only be a detour to the sign-in screen.
   */
  linkTags?: boolean;
}) {
  if (entities.length === 0) {
    return <p className="whitespace-pre-wrap text-base text-text">{body}</p>;
  }

  // Code points, so offsets from the server line up with what we index.
  const chars = Array.from(body);

  // The server does not promise an order, and overlapping spans would produce duplicated text.
  const ordered = [...entities].sort((a, b) => a.start - b.start);

  const nodes: React.ReactNode[] = [];
  let cursor = 0;

  ordered.forEach((span, index) => {
    // Defensive against a malformed or overlapping span rather than trusting the input: a bad
    // offset should cost one piece of markup, not corrupt the whole body.
    if (span.start < cursor || span.end > chars.length || span.start >= span.end) {
      return;
    }

    if (span.start > cursor) {
      nodes.push(chars.slice(cursor, span.start).join(''));
    }

    const text = chars.slice(span.start, span.end).join('');
    const key = `${span.kind}-${span.start}-${index}`;

    switch (span.kind) {
      case 'MENTION':
        nodes.push(
          span.resolved ? (
            // Links to the handle as written, which is what the user typed and what the server
            // resolved. The leading @ is part of the span text, so it is stripped for the URL.
            <Link
              key={key}
              href={`/u/${text.replace(/^@/, '')}`}
              className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
            >
              {text}
            </Link>
          ) : (
            <span key={key}>{text}</span>
          ),
        );
        break;

      case 'HASHTAG': {
        // The server's normalised tag when it sent one, else the text as written. `/tags/[tag]` exists now, so
        // this is a link — it used to be plain text because a link to a missing page is worse than none.
        const tag = normaliseTag(span.hashtag ?? text);
        nodes.push(
          linkTags && tag ? (
            <Link
              key={key}
              href={tagPath(tag)}
              className="nx-focusable rounded-sm font-medium text-accent-text hover:underline"
            >
              {text}
            </Link>
          ) : (
            <span key={key} className="font-medium text-accent-text">
              {text}
            </span>
          ),
        );
        break;
      }

      case 'LINK':
        nodes.push(
          <a
            key={key}
            href={span.url ?? text}
            // noopener stops the target reaching back through window.opener; noreferrer keeps the
            // full URL, which can contain a post id, out of the destination's referer log.
            rel="noopener noreferrer nofollow ugc"
            target="_blank"
            className="nx-focusable rounded-sm text-accent-text underline decoration-border-strong underline-offset-2 hover:decoration-accent"
          >
            {text}
          </a>,
        );
        break;

      default:
        nodes.push(text);
    }

    cursor = span.end;
  });

  if (cursor < chars.length) {
    nodes.push(chars.slice(cursor).join(''));
  }

  return <p className="whitespace-pre-wrap text-base text-text">{nodes}</p>;
}
