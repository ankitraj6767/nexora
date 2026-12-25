import { getViewer } from './viewer';

/**
 * Metadata is publication, but an authenticated blocked reader is not an anonymous crawler.
 * For a signed-in request first reapply the ordinary viewer gate; only the authorized entity's
 * anonymous projection may contribute indexable copy. A denial or uncertain session never
 * falls back to anonymous content. Genuine signed-out requests retain public SEO.
 */
export async function readViewerMetadata<T>(
  read: (anonymous: boolean) => Promise<T>,
  identity: (record: T) => string | undefined,
): Promise<{ seen: T | null; publicRecord: T | null }> {
  const viewer = await getViewer().catch(() => null);
  if (!viewer || viewer.kind === 'expired') return { seen: null, publicRecord: null };
  let seen: T | null = null;
  if (viewer.kind === 'signed-in') {
    seen = await read(false).catch(() => null);
    if (!seen || !identity(seen)) return { seen: null, publicRecord: null };
  }
  const publicRecord = await read(true).catch(() => null);
  if (
    !publicRecord ||
    !identity(publicRecord) ||
    (seen && identity(seen) !== identity(publicRecord))
  )
    return { seen, publicRecord: null };
  return { seen, publicRecord };
}
