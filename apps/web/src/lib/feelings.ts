import en from '@/i18n/messages/en.json';
import type { MessageKey, Translator } from '@/i18n/translate';
import type { PostView } from './types';

/**
 * Feelings and places on a post, as one line of text.
 *
 * `PostView.feeling` is a key from `GET /meta/feelings` (a closed catalogue the server validates), and clients
 * render their own localised label for it. A key this build has no label for — one added to the catalogue after
 * this client shipped — is left out rather than printed raw: `MISSING_SOMEONE` shown under somebody's name reads
 * as a bug.
 *
 * Usable from both server and client components: it takes the translator rather than reaching for one.
 */
export function feelingLabelKey(key: string | undefined): MessageKey | null {
  return key && Object.prototype.hasOwnProperty.call(en.feelings, key)
    ? (`feelings.${key}` as MessageKey)
    : null;
}

/** "feeling grateful · at Mumbai", or null when the post carries neither. */
export function postContextLine(
  t: Translator,
  post: Pick<PostView, 'feeling' | 'locationName' | 'location'>,
): string | null {
  const parts: string[] = [];
  const feelingKey = feelingLabelKey(post.feeling);
  if (feelingKey) {
    parts.push(t('post.feelingLine', { feeling: t(feelingKey) }));
  }
  const place = post.location?.name ?? post.locationName;
  if (place) {
    parts.push(t('post.atPlace', { place }));
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}
