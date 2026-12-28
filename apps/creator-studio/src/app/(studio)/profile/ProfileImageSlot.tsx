'use client';
import { useRef, useState } from 'react';
import {
  requestImageTicket,
  completeProfileImage,
  readProfileImageAsset,
  attachProfileImage,
  removeProfileImage,
  readProfileImage,
} from './actions';
import type { ImageSlot, ImageAsset, ProfileImage } from './profile-image-receipt';

const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp'];
export function ProfileImageSlot({
  ownerId,
  slot,
  currentUrl,
  initialAssetId,
  processing,
}: {
  ownerId: string;
  slot: ImageSlot;
  currentUrl?: string;
  initialAssetId: string | null;
  processing: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const gate = useRef(false);
  const [current, setCurrent] = useState({ assetId: initialAssetId, url: currentUrl, processing });
  const [asset, setAsset] = useState<ImageAsset | null>(null);
  const [assetId, setAssetId] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState<{
    requestedId: string | null;
    originalId: string | null;
  } | null>(null);
  const [removing, setRemoving] = useState(false);
  const label = slot === 'avatar' ? 'Profile photo' : 'Cover image';

  function resetCandidate() {
    setAsset(null);
    setAssetId(null);
    setFileName(null);
    setSent(false);
  }
  function applied(image: ProfileImage, noticeText: string) {
    setCurrent({
      assetId: image.assetId,
      url: image.url,
      processing: image.assetId !== null && image.status !== 'READY',
    });
    setNotice(noticeText);
    setError(null);
    setUncertain(null);
    setRemoving(false);
    resetCandidate();
  }
  async function complete(id: string) {
    setPending('Confirming upload…');
    const result = await completeProfileImage(ownerId, id);
    setAsset(result.asset ?? null);
    setError(result.error ?? null);
  }
  async function upload(file: File) {
    if (gate.current || assetId || uncertain) return;
    if (!ACCEPTED.includes(file.type) || file.size <= 0) {
      setError('Choose a nonempty JPEG, PNG or WebP image.');
      return;
    }
    gate.current = true;
    setPending('Requesting upload…');
    setError(null);
    setNotice(null);
    setFileName(file.name);
    try {
      const result = await requestImageTicket(ownerId, file.type, file.size);
      if (!result.ticket) {
        setError(result.error ?? 'The upload could not start.');
        return;
      }
      setAssetId(result.ticket.assetId);
      setPending('Uploading…');
      const put = await fetch(result.ticket.url, {
        method: 'PUT',
        headers: result.ticket.headers,
        body: file,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
      if (!put.ok) {
        setError('Storage did not confirm the file. Your existing image was not changed.');
        return;
      }
      setSent(true);
      await complete(result.ticket.assetId);
    } catch {
      setError('The upload could not be confirmed. Your existing image was not changed.');
    } finally {
      gate.current = false;
      setPending(null);
    }
  }
  async function checkAsset(finish = false) {
    if (gate.current || !assetId || (finish && !sent)) return;
    gate.current = true;
    setPending('Checking image…');
    setError(null);
    try {
      if (finish) await complete(assetId);
      else {
        const result = await readProfileImageAsset(ownerId, assetId);
        setAsset(result.asset ?? null);
        setError(result.error ?? null);
      }
    } catch {
      setError('The image status could not be confirmed.');
    } finally {
      gate.current = false;
      setPending(null);
    }
  }
  async function change(requestedId: string | null) {
    if (gate.current || uncertain || (requestedId !== null && asset?.status !== 'READY')) return;
    gate.current = true;
    setPending(requestedId ? 'Saving image…' : 'Removing image…');
    setError(null);
    setNotice(null);
    const originalId = current.assetId;
    try {
      const result = requestedId
        ? await attachProfileImage(ownerId, slot, requestedId, originalId)
        : await removeProfileImage(ownerId, slot, originalId);
      if (result.image?.userId === ownerId)
        applied(result.image, requestedId ? `${label} updated.` : `${label} removed.`);
      else {
        setError(result.error ?? 'The change could not be confirmed.');
        if (result.check || result.image) setUncertain({ requestedId, originalId });
      }
    } catch {
      setError(
        'The change could not be confirmed. Check your current profile image before retrying.',
      );
      setUncertain({ requestedId, originalId });
    } finally {
      gate.current = false;
      setPending(null);
    }
  }
  async function checkCurrent() {
    if (gate.current || !uncertain) return;
    gate.current = true;
    setPending('Checking profile image…');
    setError(null);
    try {
      const result = await readProfileImage(ownerId, slot);
      if (result.image?.userId !== ownerId) {
        setError(result.error ?? 'The current image could not be confirmed.');
        return;
      }
      const image = result.image;
      if (
        image.assetId === uncertain.requestedId &&
        (image.assetId === null || (image.status === 'READY' && image.kind === 'IMAGE'))
      ) {
        applied(image, image.assetId ? `${label} updated.` : `${label} removed.`);
      } else if (image.assetId === uncertain.originalId) {
        setCurrent({
          assetId: image.assetId,
          url: image.url,
          processing: image.assetId !== null && image.status !== 'READY',
        });
        setUncertain(null);
        setError('The previous image is still current. You may explicitly retry the change.');
      } else
        setError('A different profile image is current. Refresh the profile before editing again.');
    } catch {
      setError('The current image could not be confirmed. Check again before retrying.');
    } finally {
      gate.current = false;
      setPending(null);
    }
  }
  const failed = asset?.status === 'FAILED' || asset?.status === 'REJECTED';
  return (
    <section aria-label={label} className="space-y-8">
      <p className="text-sm font-medium text-text">{label}</p>
      {slot === 'avatar' ? (
        current.url ? (
          // eslint-disable-next-line @next/next/no-img-element -- short-lived signed rendition
          <img src={current.url} alt="" className="size-96 rounded-full object-cover" />
        ) : (
          <div className="size-96 rounded-full bg-surface-sunken" aria-hidden="true" />
        )
      ) : (
        <div
          className="h-96 w-full overflow-hidden rounded-md bg-surface-sunken bg-cover bg-center"
          style={current.url ? { backgroundImage: `url("${current.url}")` } : undefined}
          aria-hidden="true"
        />
      )}
      {current.processing && (
        <p className="text-xs text-text-muted">Your {label.toLowerCase()} is still processing.</p>
      )}
      <input
        ref={input}
        id={`${slot}-file`}
        type="file"
        accept={ACCEPTED.join(',')}
        className="sr-only"
        aria-label={`Choose a new ${label.toLowerCase()}`}
        disabled={Boolean(pending ?? assetId ?? uncertain)}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void upload(file);
        }}
      />
      {!assetId && !uncertain && !removing && (
        <div className="flex flex-wrap gap-8">
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={Boolean(pending)}
            onClick={() => input.current?.click()}
          >
            {current.assetId ? `Replace ${label.toLowerCase()}` : `Add ${label.toLowerCase()}`}
          </button>
          {current.assetId && (
            <button
              type="button"
              className="nx-btn-ghost"
              disabled={Boolean(pending)}
              onClick={() => {
                setRemoving(true);
                setNotice(null);
              }}
            >
              Remove
            </button>
          )}
        </div>
      )}
      {removing && !uncertain && (
        <div role="group" aria-label="Confirm removal" className="space-y-8">
          <p className="text-xs">Remove your current {label.toLowerCase()}?</p>
          <button
            type="button"
            className="nx-btn-danger"
            disabled={Boolean(pending)}
            onClick={() => change(null)}
          >
            Confirm remove
          </button>
          <button
            type="button"
            className="nx-btn-ghost"
            disabled={Boolean(pending)}
            onClick={() => setRemoving(false)}
          >
            Cancel
          </button>
        </div>
      )}
      {assetId && (
        <div className="space-y-8">
          <p className="text-xs text-text-muted">
            New image: {fileName}. Not yet attached to your profile.
          </p>
          {!pending && asset?.status === 'READY' && !uncertain && (
            <>
              <p role="status" className="text-xs">
                New image ready. Your previous image has not changed.
              </p>
              <button type="button" className="nx-btn-primary" onClick={() => change(assetId)}>
                Use this image
              </button>
            </>
          )}
          {!pending && asset && ['UPLOADED', 'PROCESSING'].includes(asset.status) && (
            <p role="status" className="text-xs">
              Uploaded, processing. Your previous image has not changed.
            </p>
          )}
          {!pending && failed && (
            <p role="alert" className="text-xs text-danger">
              This image could not be processed. Your previous image has not changed.
            </p>
          )}
          {!uncertain && asset?.status !== 'READY' && !failed && (
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={Boolean(pending)}
              onClick={() => checkAsset()}
            >
              Check image readiness
            </button>
          )}
          {!uncertain && sent && (!asset || asset.status === 'PENDING') && (
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={Boolean(pending)}
              onClick={() => checkAsset(true)}
            >
              Finish upload
            </button>
          )}
          {!uncertain && (
            <button
              type="button"
              className="nx-btn-ghost"
              disabled={Boolean(pending)}
              onClick={() => {
                resetCandidate();
                setError(null);
              }}
            >
              Discard new image
            </button>
          )}
        </div>
      )}
      {pending && (
        <p role="status" className="text-xs">
          {pending}
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-success">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {uncertain && (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={Boolean(pending)}
          onClick={checkCurrent}
        >
          Check current profile image
        </button>
      )}
      {(notice ?? uncertain) && (
        <button
          type="button"
          disabled={Boolean(pending)}
          className="nx-btn-secondary"
          onClick={() => window.location.reload()}
        >
          Refresh profile
        </button>
      )}
    </section>
  );
}
