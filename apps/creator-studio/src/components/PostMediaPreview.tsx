import type { PostMediaRead } from '@/lib/post-media-preview';
import { kindLabel, statusOf } from '@/lib/media';
/** A bounded visual preview of authorized native media, not a complete media review. */
export function PostMediaPreview({ media }: { media: PostMediaRead }) {
  if (media.status === 'unavailable')
    return (
      <p role="alert" className="mt-8 text-sm text-text-muted">
        Attached media could not be confirmed. This is not a complete view of the post.
      </p>
    );
  if (media.items.length === 0) return null;
  return (
    <section aria-label="Attached media" className="mt-12 space-y-8">
      <p className="text-sm font-medium text-text">Attached media</p>
      <ul className="grid gap-8 sm:grid-cols-2">
        {media.items.map((item, index) => (
          <li
            key={item.id}
            className="overflow-hidden rounded-md border border-border p-8 space-y-4"
          >
            <p className="text-xs text-text-muted">
              {kindLabel(item.kind)} {index + 1} · {statusOf(item.status).label}
            </p>
            {item.previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- native short-lived signed rendition must not be cached by next/image
              <img
                src={item.previewUrl}
                alt={item.altText ?? ''}
                referrerPolicy="no-referrer"
                loading="lazy"
                className="max-h-96 w-full object-contain bg-surface-sunken"
              />
            ) : item.status === 'READY' ? (
              <p className="text-sm text-text-muted">
                {item.kind === 'AUDIO' || item.kind === 'DOCUMENT'
                  ? 'Preview is not supported in Studio.'
                  : 'The current preview is unavailable.'}
              </p>
            ) : (
              <p className="text-sm text-text-muted">
                {item.status === 'FAILED' || item.status === 'REJECTED'
                  ? 'This media could not be processed or accepted.'
                  : 'This media is not ready for preview.'}
              </p>
            )}
            {item.kind === 'VIDEO' && item.previewUrl ? (
              <p className="text-xs text-text-subtle">
                Poster image only; video playback is not shown here.
              </p>
            ) : null}
            {item.altText ? (
              <p className="break-words text-xs text-text-muted">Description: {item.altText}</p>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="text-xs text-text-subtle">
        Previews may be unavailable or partial. This is not a complete review of all attached media.
      </p>
    </section>
  );
}
