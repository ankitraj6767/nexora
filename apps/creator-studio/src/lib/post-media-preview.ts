const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Kind = 'IMAGE' | 'GIF' | 'VIDEO' | 'AUDIO' | 'DOCUMENT';
type Status = 'PENDING' | 'UPLOADED' | 'PROCESSING' | 'READY' | 'FAILED' | 'REJECTED';
export interface PostAttachment {
  id: string;
  kind: Kind;
  status: Status;
  altText?: string;
  previewUrl?: string;
}
export type PostMediaRead =
  | { status: 'ready'; items: PostAttachment[] }
  | { status: 'unavailable' };
function object(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}
function kind(raw: unknown): raw is Kind {
  return (
    raw === 'IMAGE' || raw === 'GIF' || raw === 'VIDEO' || raw === 'AUDIO' || raw === 'DOCUMENT'
  );
}
function status(raw: unknown): raw is Status {
  return (
    raw === 'PENDING' ||
    raw === 'UPLOADED' ||
    raw === 'PROCESSING' ||
    raw === 'READY' ||
    raw === 'FAILED' ||
    raw === 'REJECTED'
  );
}
function liveExpiry(raw: unknown, now: number): boolean {
  return (
    typeof raw === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(raw) &&
    Date.parse(raw) > now &&
    new Date(raw).toISOString().slice(0, 19) === raw.slice(0, 19)
  );
}
function preview(raw: unknown[], kind: Kind, now: number): string | undefined {
  const variants =
    kind === 'VIDEO'
      ? ['POSTER']
      : kind === 'IMAGE' || kind === 'GIF'
        ? ['LARGE', 'MEDIUM', 'SMALL', 'THUMB']
        : [];
  for (const variant of variants) {
    for (const value of raw) {
      const r = object(value);
      if (
        r?.variant !== variant ||
        typeof r.url !== 'string' ||
        !liveExpiry(r.expiresAt, now) ||
        typeof r.contentType !== 'string' ||
        !/^image\/(jpeg|png|webp|gif|avif)$/i.test(r.contentType) ||
        /["'\\\s]/.test(r.url) ||
        Array.from(r.url).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
      )
        continue;
      try {
        const url = new URL(r.url);
        if (
          ['http:', 'https:'].includes(url.protocol) &&
          !url.username &&
          !url.password &&
          !url.hash
        )
          return r.url;
      } catch {
        /* Invalid/expired native rendition never becomes an image. */
      }
    }
  }
}
/** Media only from the already-authorized PostView projection. No third-party lookup or storage access. */
export function checkedPostMedia(raw: unknown, now = Date.now()): PostMediaRead {
  const unavailable = { status: 'unavailable' } as const;
  // Runtime settings cap native per-post media at 20. Missing is not an empty attachment list.
  if (!Array.isArray(raw) || raw.length > 20) return unavailable;
  const items: PostAttachment[] = [];
  const seen = new Set<string>();
  for (const value of raw as unknown[]) {
    const media = object(value);
    if (
      !media ||
      typeof media.id !== 'string' ||
      !UUID.test(media.id) ||
      seen.has(media.id.toLowerCase()) ||
      !kind(media.kind) ||
      !status(media.status) ||
      !Array.isArray(media.renditions) ||
      (media.status !== 'READY' && media.renditions.length !== 0) ||
      (media.altText != null && typeof media.altText !== 'string')
    )
      return unavailable;
    seen.add(media.id.toLowerCase());
    const url =
      media.status === 'READY'
        ? preview(media.renditions as unknown[], media.kind, now)
        : undefined;
    items.push({
      id: media.id,
      kind: media.kind,
      status: media.status,
      ...(typeof media.altText === 'string' ? { altText: media.altText } : {}),
      ...(url ? { previewUrl: url } : {}),
    });
  }
  return { status: 'ready', items };
}
