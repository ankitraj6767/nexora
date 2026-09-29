import type { MessageKey, Translator } from '@/i18n/translate';

/** `posts.api.CommunityRemovalReason` values this client has copy for. */
const KNOWN = new Set(['BREAKS_RULES', 'OFF_TOPIC', 'SPAM', 'HARASSMENT', 'OTHER']);

/**
 * The reader-facing words for why a community's moderators removed a post (V1078). A reason the server added after
 * this client shipped is still shown, sentence-cased, rather than hidden — the author is owed the reason.
 */
export function removalReasonText(t: Translator, reason: string): string {
  if (KNOWN.has(reason)) {
    return t(`communities.page.removeReasons.${reason}` as MessageKey);
  }
  const words = reason.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
