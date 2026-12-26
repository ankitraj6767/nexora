import type { MediaView } from './types';

export type ImageDescriptionScope = {
  postId: string;
  viewerId: string;
  authorPageId?: string;
  assetId: string;
  base: string;
};

/** Missing/null is the backend's explicit cleared description; malformed values are unavailable. */
export function imageDescription(media: MediaView | null | undefined): string | null {
  if (!media) return null;
  return media.altText == null ? '' : typeof media.altText === 'string' ? media.altText : null;
}

export function confirmedImageDescription(
  media: MediaView | null | undefined,
  assetId: string,
  description: string,
): media is MediaView {
  return (
    media?.id === assetId &&
    media.kind === 'IMAGE' &&
    media.status === 'READY' &&
    imageDescription(media) === description
  );
}

export function postImageAttachment(
  media: MediaView[] | undefined,
  assetId: string,
  description: string,
): boolean {
  if (!Array.isArray(media)) return false;
  const matches = media.filter((item) => item?.id === assetId);
  return matches.length === 1 && confirmedImageDescription(matches[0], assetId, description);
}
