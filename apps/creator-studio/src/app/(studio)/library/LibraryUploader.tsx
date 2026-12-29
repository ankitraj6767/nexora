'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { issueLibraryUpload, finishLibraryUpload, readLibraryUpload } from './upload-actions';
import { VISUAL_TYPES, acceptsVisual, type LibraryUpload } from './upload-receipt';

export function LibraryUploader({ ownerId }: { ownerId: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [asset, setAsset] = useState<string | null>(null);
  const [bytesSent, setBytesSent] = useState(false);
  const [receipt, setReceipt] = useState<LibraryUpload | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const transferRef = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);

  function reset() {
    setFile(null);
    setAsset(null);
    setBytesSent(false);
    setReceipt(null);
    setError(null);
    if (input.current) input.current.value = '';
  }
  async function confirm(id: string) {
    setPending('Confirming upload…');
    const result = await finishLibraryUpload(ownerId, id);
    setReceipt(result.upload ?? null);
    setError(result.error ?? null);
  }
  function cancelTransfer() {
    const transfer = transferRef.current;
    if (!transfer || transfer.signal.aborted) return;
    setPending('Stopping transfer…');
    transfer.abort();
  }
  async function upload() {
    if (busy.current || asset || !file) return;
    if (!acceptsVisual(file.type, file.size)) {
      setError('Choose a supported, nonempty photo, GIF or video.');
      return;
    }
    busy.current = true;
    setError(null);
    setPending('Requesting upload…');
    let transfer: AbortController | null = null;
    try {
      const result = await issueLibraryUpload(ownerId, file.type, file.size);
      if (!result.ticket) {
        setError(result.error ?? 'The upload could not start.');
        return;
      }
      const ticket = result.ticket;
      setAsset(ticket.assetId);
      transfer = new AbortController();
      transferRef.current = transfer;
      setPending('Uploading…');
      const stored = await fetch(ticket.url, {
        method: ticket.method,
        headers: ticket.headers,
        body: file,
        signal: transfer.signal,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
      // Cancellation can race a completed storage request. Never confirm the asset after an aborted PUT.
      if (transfer.signal.aborted) {
        setError(
          'Transfer stopped. Storage may already have received the file. Check its status before trying again.',
        );
        return;
      }
      transferRef.current = null;
      if (!stored.ok) {
        setError('Storage did not confirm the file. Check its status before trying again.');
        return;
      }
      setBytesSent(true);
      await confirm(ticket.assetId);
    } catch {
      setError(
        transfer?.signal.aborted
          ? 'Transfer stopped. Storage may already have received the file. Check its status before trying again.'
          : 'The upload could not be confirmed. Check its status before trying again.',
      );
    } finally {
      transferRef.current = null;
      busy.current = false;
      setPending(null);
    }
  }
  async function check(finish = false) {
    if (busy.current || !asset || (finish && !bytesSent)) return;
    busy.current = true;
    setError(null);
    setPending('Checking upload…');
    try {
      if (finish) await confirm(asset);
      else {
        const result = await readLibraryUpload(ownerId, asset);
        setReceipt(result.upload ?? null);
        setError(result.error ?? null);
      }
    } catch {
      setError('The upload status is unavailable. Check again before retrying.');
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  const status = receipt?.status;
  const successful = status === 'READY' || status === 'UPLOADED' || status === 'PROCESSING';
  const failed = status === 'FAILED' || status === 'REJECTED';
  return (
    <section className="nx-card mb-12 space-y-12 p-16" aria-label="Upload to media library">
      <h2 className="text-base font-semibold">Add media</h2>
      <p className="text-sm text-text-muted">
        Upload a photo, GIF or video to your own library. Nothing is attached or published
        automatically.
      </p>
      <label className="nx-label" htmlFor="library-upload-file">
        Choose a file
      </label>
      <input
        id="library-upload-file"
        ref={input}
        className="nx-input"
        type="file"
        accept={VISUAL_TYPES.join(',')}
        disabled={Boolean(pending ?? asset)}
        onChange={(event) => {
          setFile(event.target.files?.[0] ?? null);
          setError(null);
        }}
      />
      {!asset && (
        <button
          className="nx-btn-primary"
          type="button"
          disabled={!file || Boolean(pending)}
          onClick={upload}
        >
          Upload to library
        </button>
      )}
      {pending && (
        <p role="status" className="text-sm">
          {pending}
        </p>
      )}
      {pending === 'Uploading…' || pending === 'Stopping transfer…' ? (
        <button
          type="button"
          className="nx-btn-secondary"
          disabled={pending === 'Stopping transfer…'}
          onClick={cancelTransfer}
        >
          Cancel upload
        </button>
      ) : null}
      {!pending && successful && (
        <p role="status" className="text-sm">
          {status === 'READY'
            ? 'Ready to use in a post. Nothing has been published.'
            : 'Uploaded. Processing is underway; the file is not ready to attach yet.'}
        </p>
      )}
      {!pending && status === 'PENDING' && (
        <p role="status" className="text-sm">
          The upload has not been confirmed yet.
        </p>
      )}
      {!pending && failed && (
        <p role="alert" className="text-sm text-danger">
          This file {status === 'REJECTED' ? 'was not accepted' : 'could not be processed'}. It is
          not ready to use.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {asset && (
        <div className="flex flex-wrap gap-8">
          {status !== 'READY' && !failed && (
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={Boolean(pending)}
              onClick={() => check()}
            >
              Check upload status
            </button>
          )}
          {bytesSent && !successful && !failed && (
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={Boolean(pending)}
              onClick={() => check(true)}
            >
              Finish upload
            </button>
          )}
          {status === 'READY' && (
            <Link href="/content" className="nx-btn-primary">
              Open post composer
            </Link>
          )}
          {(successful || failed) && (
            <button
              type="button"
              className="nx-btn-secondary"
              disabled={Boolean(pending)}
              onClick={() => window.location.assign('/library')}
            >
              Refresh library
            </button>
          )}
          <button
            type="button"
            className="nx-btn-secondary"
            disabled={Boolean(pending)}
            onClick={reset}
          >
            {successful || failed ? 'Choose another file' : 'Discard this upload attempt'}
          </button>
        </div>
      )}
    </section>
  );
}
