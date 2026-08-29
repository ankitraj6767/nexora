'use client';

import { useState, useTransition } from 'react';
import type { DataRequestView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { downloadExport, requestExport } from './account-actions';

/**
 * Request and download a copy of your data.
 *
 * <h2>The download URL is used immediately and never rendered as a link</h2>
 * `POST /export/{id}/download` mints a signed URL that is a bearer capability for a complete copy of the
 * account and lives for minutes. So it is opened straight away via `window.location` and never written
 * into the DOM as an `href` — an anchor would persist in the page, survive in the back/forward cache, and
 * be copyable out of the DOM long after the person had walked away from the screen.
 *
 * For the same reason the page is not revalidated after minting one: re-rendering would place the URL in a
 * server-rendered payload.
 *
 * <h2>Two expiry dates, and the right one is shown</h2>
 * `urlExpiresAt` is when the link dies (minutes) and `archiveExpiresAt` is when the archive is deleted
 * (days). Only the second is worth telling somebody, because the first is already spent by the time they
 * read it.
 */
export function ExportPanel({ requests }: { requests: DataRequestView[] }) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Which request is having its password collected. Null when no form is open.
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [checksum, setChecksum] = useState<string | null>(null);

  const latest = requests[0];
  const inFlight = requests.some(
    (request) => !request.downloadable && request.completedAt === undefined,
  );

  return (
    <section aria-labelledby="export-heading" className="nx-card p-16">
      <h2 id="export-heading" className="text-base font-semibold">
        Download your data
      </h2>
      <p className="mt-4 text-xs text-text-muted">
        A ZIP containing your posts, comments, messages, profile, settings and the accounts you have
        blocked. Building it takes a few minutes, and we will keep it available for a limited time.
      </p>
      <p className="mt-4 text-xs text-text-subtle">
        Confirming your password is required to download, because the archive is everything.
      </p>

      <div className="mt-12">
        <button
          type="button"
          onClick={() =>
            startTransition(async () => {
              setError(null);
              setNotice(null);
              const result = await requestExport();
              if (!result.ok) {
                setError(result.error ?? 'We could not start your export.');
              } else if (result.alreadyQueued) {
                // Not an error: the server returned the export that was already queued rather than
                // making a second one. Saying so prevents somebody pressing it repeatedly.
                setNotice('An export is already being prepared. We have not started a second one.');
              } else {
                setNotice('Started. It will appear below when it is ready.');
              }
            })
          }
          disabled={isPending}
          className="nx-btn-secondary"
        >
          <span aria-live="polite">{isPending ? 'Working…' : 'Request an export'}</span>
        </button>
      </div>

      {notice ? (
        <p aria-live="polite" className="mt-8 text-xs text-text-muted">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-8 text-xs text-danger">
          {error}
        </p>
      ) : null}

      {inFlight && !notice ? (
        <p className="mt-8 text-xs text-text-muted">
          An export is being prepared. Reload this page in a few minutes.
        </p>
      ) : null}

      {requests.length > 0 ? (
        <ul className="mt-16 divide-y divide-border border-t border-border">
          {requests.map((request) => (
            <li key={request.requestId} className="py-12">
              <div className="flex flex-wrap items-center justify-between gap-8">
                <div className="min-w-0">
                  <p className="text-sm text-text">{request.status}</p>
                  <p className="text-xs text-text-muted">
                    Requested{' '}
                    <time dateTime={request.createdAt} title={absoluteTime(request.createdAt)}>
                      {relativeTime(request.createdAt)}
                    </time>
                    {request.downloadExpiresAt ? (
                      <> · available until {absoluteTime(request.downloadExpiresAt)}</>
                    ) : null}
                  </p>
                  {request.failureReason ? (
                    <p className="mt-2 text-xs text-danger">{request.failureReason}</p>
                  ) : null}
                </div>

                {request.downloadable ? (
                  <button
                    type="button"
                    onClick={() => {
                      setDownloadingId(request.requestId);
                      setPassword('');
                      setChecksum(null);
                      setError(null);
                    }}
                    className="nx-btn-primary px-16 text-xs"
                  >
                    Download
                  </button>
                ) : null}
              </div>

              {downloadingId === request.requestId ? (
                <div className="mt-12 space-y-8 border-t border-border pt-12">
                  <label htmlFor={`export-password-${request.requestId}`} className="nx-label">
                    Confirm your password
                  </label>
                  <input
                    id={`export-password-${request.requestId}`}
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    className="nx-input"
                  />
                  <div className="flex items-center gap-8">
                    <button
                      type="button"
                      onClick={() => setDownloadingId(null)}
                      disabled={isPending}
                      className="nx-btn-secondary px-12 text-xs"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        startTransition(async () => {
                          setError(null);
                          const result = await downloadExport(request.requestId, password);
                          if (!result.ok || !result.url) {
                            setError(result.error ?? 'We could not prepare your download.');
                            return;
                          }
                          // Used immediately rather than rendered. See the class comment.
                          setPassword('');
                          setDownloadingId(null);
                          setChecksum(result.manifestSha256 ?? null);
                          window.location.href = result.url;
                        })
                      }
                      disabled={isPending || password === ''}
                      className="nx-btn-primary px-12 text-xs"
                    >
                      <span aria-live="polite">{isPending ? 'Preparing…' : 'Get my data'}</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {checksum ? (
        <div className="mt-12 border-t border-border pt-12">
          <p className="text-xs text-text-muted">
            Your download should be starting. You can check the file you received against this
            checksum:
          </p>
          {/* Surfaced so somebody can verify the archive is the one we produced. */}
          <p className="mt-4 break-all font-mono text-2xs text-text-subtle">SHA-256 {checksum}</p>
        </div>
      ) : null}

      {latest === undefined ? (
        <p className="mt-12 text-xs text-text-subtle">You have not requested an export before.</p>
      ) : null}
    </section>
  );
}
