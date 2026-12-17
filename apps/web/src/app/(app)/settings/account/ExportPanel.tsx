'use client';

import { useRef, useState, useTransition } from 'react';
import type { DataRequestView } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { useLocale } from '@/i18n/client';
import { downloadExport, requestExport } from './account-actions';

/** One part already handed to the browser: its manifest checksum and, when known, its size. */
interface FetchedPart {
  sha256: string | null;
  bytes: number | null;
}

function formatBytes(bytes: number, locale: string): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;
  let value = bytes;
  let index = 0;
  while (value >= 1000 && index < units.length - 1) {
    value /= 1000;
    index += 1;
  }
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: units[index],
    unitDisplay: 'short',
    maximumFractionDigits: index === 0 ? 0 : 1,
  }).format(value);
}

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
export function ExportPanel({ requests }: { requests: DataRequestView[] | null }) {
  const { t, formatLocale } = useLocale();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [unconfirmed, setUnconfirmed] = useState(false);

  // Which request is having its password collected. Null when no form is open.
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  // Parts handed to the browser for `fetchedFor`, keyed by 1-based part number, and the part count the server
  // last reported for it (which wins over the list's, should the list be stale).
  const [fetchedFor, setFetchedFor] = useState<string | null>(null);
  const [fetched, setFetched] = useState<Record<number, FetchedPart>>({});
  const [reportedPartCount, setReportedPartCount] = useState<number | null>(null);
  const [pendingPart, setPendingPart] = useState<number | null>(null);
  const partInFlight = useRef(false);
  const downloadBusy = isPending || pendingPart !== null;

  const partCountOf = (request: DataRequestView) =>
    Math.max(
      1,
      request.exportPartCount ?? 1,
      fetchedFor === request.requestId ? (reportedPartCount ?? 1) : 1,
    );

  /**
   * Mints one part's URL and navigates to it at once, as the single-part flow always has. A multi-part export
   * keeps the form (and the typed password) open so the next part is one press away; each part is still its own
   * server-side password check. Closing the form, or finishing the last part, forgets the password.
   */
  const fetchPart = (request: DataRequestView, part: number) => {
    if (partInFlight.current || downloadBusy || downloadingId !== request.requestId || !password) {
      return;
    }
    // Fence synchronous callbacks as well as rendered buttons. A pending receipt must not
    // finish against a different download form or mint another URL before this one returns.
    partInFlight.current = true;
    setPendingPart(part);
    startTransition(async () => {
      try {
        setError(null);
        let result: Awaited<ReturnType<typeof downloadExport>>;
        try {
          result = await downloadExport(request.requestId, password, part);
        } catch {
          // The action response may have been lost after the server issued a part URL.
          setError(t('accountData.downloadUnconfirmed'));
          return;
        }
        if (!result.ok || !result.url) {
          setError(result.error ?? t('accountData.downloadFailed'));
          return;
        }
        const total = Math.max(1, result.partCount ?? partCountOf(request));
        const next = {
          ...(fetchedFor === request.requestId ? fetched : {}),
          [part]: { sha256: result.manifestSha256 ?? null, bytes: result.partBytes ?? null },
        };
        setFetchedFor(request.requestId);
        setFetched(next);
        setReportedPartCount(total);
        const allDone = Array.from({ length: total }, (_, index) => index + 1).every(
          (n) => next[n] !== undefined,
        );
        if (total === 1 || allDone) {
          setPassword('');
          setDownloadingId(null);
        }
        // Used immediately rather than rendered. See the class comment.
        window.location.href = result.url;
      } finally {
        partInFlight.current = false;
        setPendingPart(null);
      }
    });
  };

  const closeDownload = () => {
    if (partInFlight.current || downloadBusy) return;
    setDownloadingId(null);
    setPassword('');
  };

  const knownRequests = requests ?? [];
  const latest = knownRequests[0];
  // The lifecycle status is authoritative: rejected or cancelled requests need not have a
  // completion date, and the download flag describes archive availability, not preparation.
  const inFlight = knownRequests.some(
    ({ status }) => status === 'RECEIVED' || status === 'VERIFIED' || status === 'IN_PROGRESS',
  );

  // Pending work is already queued. Its next step is a fresh authenticated read, not another POST.
  const checkStatus = inFlight || notice !== null || unconfirmed || requests === null;
  const canRequest = requests !== null && !inFlight && notice === null && !unconfirmed;

  return (
    <section aria-labelledby="export-heading" className="nx-card p-16">
      <h2 id="export-heading" className="text-base font-semibold">
        {t('accountData.exportTitle')}
      </h2>
      <p className="mt-4 text-xs text-text-muted">{t('accountData.exportBody')}</p>
      <p className="mt-4 text-xs text-text-subtle">{t('accountData.exportPassword')}</p>

      {canRequest ? (
        <div className="mt-12">
          <button
            type="button"
            onClick={() =>
              startTransition(async () => {
                setError(null);
                setNotice(null);
                const result = await requestExport();
                if (!result.ok) {
                  if ('unconfirmed' in result) {
                    setUnconfirmed(true);
                    setError(t('accountData.exportUnconfirmed'));
                  } else {
                    setError(result.error);
                  }
                } else if (result.alreadyQueued) {
                  // Not an error: the server returned the export that was already queued rather than
                  // making a second one. Saying so prevents somebody pressing it repeatedly.
                  setNotice(t('accountData.exportAlreadyQueued'));
                } else {
                  setNotice(t('accountData.exportStarted'));
                }
              })
            }
            disabled={isPending}
            className="nx-btn-secondary"
          >
            <span aria-live="polite">
              {isPending ? t('accountData.working') : t('accountData.requestExport')}
            </span>
          </button>
        </div>
      ) : null}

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
        <p className="mt-8 text-xs text-text-muted">{t('accountData.exportInFlight')}</p>
      ) : null}

      {checkStatus ? (
        <form action="/settings/account" method="get" className="mt-8">
          <button type="submit" className="nx-btn-secondary">
            {t('accountData.checkExportStatus')}
          </button>
        </form>
      ) : null}

      {knownRequests.length > 0 ? (
        <ul className="mt-16 divide-y divide-border border-t border-border">
          {knownRequests.map((request) => (
            <li key={request.requestId} className="py-12">
              <div className="flex flex-wrap items-center justify-between gap-8">
                <div className="min-w-0">
                  <p className="text-sm text-text">{request.status}</p>
                  <p className="text-xs text-text-muted">
                    {t('accountData.requested')}{' '}
                    <time dateTime={request.createdAt} title={absoluteTime(request.createdAt)}>
                      {relativeTime(request.createdAt)}
                    </time>
                    {request.downloadExpiresAt ? (
                      <>
                        {t('accountData.availableUntil', {
                          date: absoluteTime(request.downloadExpiresAt),
                        })}
                      </>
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
                      if (partInFlight.current || downloadBusy) return;
                      setDownloadingId(request.requestId);
                      setPassword('');
                      setError(null);
                      if (fetchedFor !== request.requestId) {
                        setFetchedFor(request.requestId);
                        setFetched({});
                        setReportedPartCount(null);
                      }
                    }}
                    disabled={downloadBusy}
                    className="nx-btn-primary px-16 text-xs"
                  >
                    {t('settings.exportParts.get')}
                  </button>
                ) : null}
              </div>

              {downloadingId === request.requestId ? (
                <div className="mt-12 space-y-8 border-t border-border pt-12">
                  <label htmlFor={`export-password-${request.requestId}`} className="nx-label">
                    {t('accountData.confirmPassword')}
                  </label>
                  <input
                    id={`export-password-${request.requestId}`}
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    className="nx-input"
                  />
                  {partCountOf(request) > 1 ? (
                    <>
                      <p className="text-xs text-text-muted">
                        {t('settings.exportParts.lead', { count: partCountOf(request) })}
                      </p>
                      <ul className="space-y-4">
                        {Array.from({ length: partCountOf(request) }, (_, index) => index + 1).map(
                          (part) => {
                            const done =
                              fetchedFor === request.requestId ? fetched[part] : undefined;
                            const label = t('settings.exportParts.part', {
                              part,
                              count: partCountOf(request),
                            });
                            return (
                              <li
                                key={part}
                                className="flex flex-wrap items-center justify-between gap-8"
                              >
                                <span className="text-sm text-text">
                                  {label}
                                  {done?.bytes != null ? (
                                    <span className="text-xs text-text-muted">
                                      {' · '}
                                      {formatBytes(done.bytes, formatLocale)}
                                    </span>
                                  ) : null}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => fetchPart(request, part)}
                                  disabled={downloadBusy || password === ''}
                                  aria-label={t('settings.exportParts.downloadPart', { part })}
                                  className={`${done ? 'nx-btn-secondary' : 'nx-btn-primary'} px-12 text-xs`}
                                >
                                  <span aria-live="polite">
                                    {pendingPart === part
                                      ? t('settings.exportParts.preparing')
                                      : done
                                        ? t('settings.exportParts.again')
                                        : t('settings.exportParts.get')}
                                  </span>
                                </button>
                              </li>
                            );
                          },
                        )}
                      </ul>
                      <div className="flex items-center gap-8">
                        <button
                          type="button"
                          onClick={closeDownload}
                          disabled={downloadBusy}
                          className="nx-btn-secondary px-12 text-xs"
                        >
                          {t('settings.exportParts.close')}
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="flex items-center gap-8">
                      <button
                        type="button"
                        onClick={closeDownload}
                        disabled={downloadBusy}
                        className="nx-btn-secondary px-12 text-xs"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="button"
                        onClick={() => fetchPart(request, 1)}
                        disabled={downloadBusy || password === ''}
                        className="nx-btn-primary px-12 text-xs"
                      >
                        <span aria-live="polite">
                          {isPending
                            ? t('settings.exportParts.preparing')
                            : t('accountData.getData')}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {fetchedFor !== null && Object.keys(fetched).length > 0 ? (
        <div className="mt-12 border-t border-border pt-12">
          <p className="text-xs text-text-muted">{t('accountData.checksum')}</p>
          {/* Surfaced so somebody can verify the archive is the one we produced — per part, when split. */}
          <ul className="mt-4 space-y-2">
            {Object.entries(fetched)
              .filter(([, part]) => part.sha256 !== null)
              .sort(([a], [b]) => Number(a) - Number(b))
              .map(([part, detail]) => (
                <li key={part} className="break-all font-mono text-2xs text-text-subtle">
                  {(reportedPartCount ?? 1) > 1
                    ? `${t('settings.exportParts.part', { part: Number(part), count: reportedPartCount ?? 1 })} · `
                    : null}
                  SHA-256 {detail.sha256}
                </li>
              ))}
          </ul>
        </div>
      ) : null}

      {requests !== null && latest === undefined && notice === null ? (
        <p className="mt-12 text-xs text-text-subtle">{t('accountData.noExports')}</p>
      ) : null}
    </section>
  );
}
