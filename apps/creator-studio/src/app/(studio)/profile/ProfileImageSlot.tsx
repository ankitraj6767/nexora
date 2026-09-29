'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { attachProfileImage, removeProfileImage, requestImageTicket } from './actions';

/** What the upload ticket accepts for a profile image. Anything else is refused before any request. */
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp'] as const;

/**
 * One profile image — avatar or cover — with upload, replace and remove.
 *
 * The bytes go from the browser straight to storage with the ticket's presigned URL and headers, sent exactly as
 * issued (they are part of the signature). Only when that PUT succeeds is the image attached, so a failed upload
 * never costs anybody their current picture. A freshly attached image may still be processing; the page says so
 * rather than drawing a broken image.
 */
export function ProfileImageSlot({
  slot,
  currentUrl,
  processing,
  hasImage,
}: {
  slot: 'avatar' | 'cover';
  /** A signed rendition URL from this render, or absent. */
  currentUrl?: string;
  processing: boolean;
  hasImage: boolean;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const label = slot === 'avatar' ? 'Profile photo' : 'Cover image';

  const upload = (file: File) => {
    setError(null);
    setStatus(null);
    if (!(ACCEPTED as readonly string[]).includes(file.type)) {
      setError('Choose a JPEG, PNG or WebP image.');
      return;
    }
    const localPreview = URL.createObjectURL(file);
    setPreview(localPreview);
    startTransition(async () => {
      try {
        setStatus('Uploading…');
        const ticketResult = await requestImageTicket(file.type, file.size);
        if (!ticketResult.ok || !ticketResult.ticket) {
          setError(ticketResult.error ?? 'We could not start that upload.');
          return;
        }
        const { ticket } = ticketResult;
        const put = await fetch(ticket.url, {
          method: ticket.method || 'PUT',
          headers: ticket.headers,
          body: file,
        });
        if (!put.ok) {
          setError('The upload did not finish. Check your connection and try again.');
          return;
        }
        setStatus('Saving…');
        const attached = await attachProfileImage(slot, ticket.assetId);
        if (!attached.ok) {
          setError(attached.error ?? 'We could not use that image.');
          return;
        }
        setStatus(`${label} updated. It may take a moment to process.`);
        router.refresh();
      } catch {
        setError('The upload did not finish. Check your connection and try again.');
      } finally {
        URL.revokeObjectURL(localPreview);
        setPreview(null);
      }
    });
  };

  const remove = () => {
    setError(null);
    setStatus(null);
    startTransition(async () => {
      const result = await removeProfileImage(slot);
      if (!result.ok) {
        setError(result.error ?? 'We could not remove that image.');
        return;
      }
      setStatus(`${label} removed.`);
      router.refresh();
    });
  };

  const shown = preview ?? currentUrl;

  return (
    <div className="space-y-8">
      <p className="text-sm font-medium text-text">{label}</p>
      {slot === 'avatar' ? (
        shown ? (
          // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed URL; next/image would cache it
          <img src={shown} alt="" className="size-96 rounded-full object-cover" />
        ) : (
          <div className="size-96 rounded-full bg-surface-sunken" aria-hidden="true" />
        )
      ) : (
        <div
          className="h-96 w-full overflow-hidden rounded-md bg-surface-sunken bg-cover bg-center"
          style={shown ? { backgroundImage: `url("${shown}")` } : undefined}
          aria-hidden="true"
        />
      )}
      {processing && !preview ? (
        <p className="text-xs text-text-muted">Your {label.toLowerCase()} is still processing.</p>
      ) : null}
      <input
        ref={input}
        id={`${slot}-file`}
        type="file"
        accept={ACCEPTED.join(',')}
        className="sr-only"
        aria-label={`Choose a new ${label.toLowerCase()}`}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) {
            upload(file);
          }
        }}
      />
      <div className="flex flex-wrap gap-8">
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={pending}
          onClick={() => input.current?.click()}
        >
          {hasImage ? `Replace ${label.toLowerCase()}` : `Add ${label.toLowerCase()}`}
        </button>
        {hasImage ? (
          <button type="button" className="nx-btn-ghost" disabled={pending} onClick={remove}>
            Remove
          </button>
        ) : null}
      </div>
      {status ? (
        <p role="status" className="text-xs text-text-muted">
          {status}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
