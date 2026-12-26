'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { ReasonOption } from '@/lib/types';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { reportReasonLabel } from '@/lib/report-reason-label';
import { fileReport, type ReportTarget } from './report-actions';

/**
 * The report form, in a modal dialog.
 *
 * <h2>Native `<dialog>`, not a div with a high z-index</h2>
 * `showModal()` gives focus trapping, `Escape` to dismiss, inert background content and top-layer
 * stacking for free — all of which a hand-rolled overlay has to reimplement and usually gets partly
 * wrong. The one thing it does not do is close on a backdrop click, so that is wired explicitly below.
 *
 * <h2>Reasons come from the server</h2>
 * `GET /reports/reasons` is the platform's own policy vocabulary — 32 values today. A local list would
 * drift from the enum and start sending reasons the server rejects, so only the *prose* is local:
 * `NON_CONSENSUAL_INTIMATE_IMAGERY` is a database value and "Intimate images shared without consent"
 * is what a person reads.
 *
 * An unrecognised reason still renders, sentence-cased from the enum, rather than being dropped. A
 * reason the server offers and the client silently hides is a report somebody cannot file.
 *
 * <h2>A select, not a radio group</h2>
 * With 32 reasons a radio list is several screens long on a phone and buries the catch-all at the
 * bottom. A native select is one tap, uses the platform's own long-list picker, and is announced as
 * "Reason, combo box" rather than as 32 separate controls.
 */

const MAX_DETAIL = 2000;

export function ReportDialog({
  targetType,
  targetId,
  expectedViewerId,
  expectedCommunityOwnerId,
  targetLabel,
  sourceSurface,
  reasons,
  compact = false,
}: {
  targetType: ReportTarget;
  targetId: string;
  expectedViewerId: string;
  expectedCommunityOwnerId?: string;
  targetLabel: string;
  sourceSurface: string;
  reasons: ReasonOption[];
  compact?: boolean;
}) {
  const t = useT();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [alreadyReported, setAlreadyReported] = useState(false);
  const lock = useRef(false);
  const activeViewer = useReactionViewer();
  const initialScope = useRef({ expectedViewerId, targetType, targetId, expectedCommunityOwnerId });
  const retired = useRef(false);
  if (
    activeViewer !== expectedViewerId ||
    initialScope.current.expectedViewerId !== expectedViewerId ||
    initialScope.current.targetType !== targetType ||
    initialScope.current.targetId !== targetId ||
    initialScope.current.expectedCommunityOwnerId !== expectedCommunityOwnerId ||
    (targetType === 'COMMUNITY' &&
      (!expectedCommunityOwnerId || expectedCommunityOwnerId === expectedViewerId))
  )
    retired.current = true;
  const ownerMatches = activeViewer === expectedViewerId && !retired.current;
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const formId = useId();

  // The dialog is driven from state rather than by calling showModal() in the click handler, so React
  // and the DOM agree on whether it is open even when it closes via Escape or the backdrop.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Alphabetical by the label a person actually reads, with the catch-all pinned last. Sorting by the
  // enum value would order by an implementation detail and scatter related reasons.
  const ordered = open
    ? [...reasons].sort((a, b) => {
        if (a.isCatchAll !== b.isCatchAll) {
          return Number(a.isCatchAll) - Number(b.isCatchAll);
        }
        return reportReasonLabel(t, a.reason).localeCompare(reportReasonLabel(t, b.reason));
      })
    : [];

  const detailLength = Array.from(detail).length;
  const detailOver = detailLength > MAX_DETAIL;

  function submit() {
    if (
      !ownerMatches ||
      lock.current ||
      unconfirmed ||
      alreadyReported ||
      sent ||
      detailOver ||
      !ordered.some((option) => option.reason === reason)
    )
      return;
    lock.current = true;
    setIsPending(true);
    setError(null);
    void (async () => {
      try {
        // Reporting does not block the account. The exact viewer scope is checked again on the server.
        const args = [
          targetType,
          targetId,
          reason,
          detail,
          false,
          sourceSurface,
          expectedViewerId,
        ] as const;
        const result =
          targetType === 'COMMUNITY'
            ? await fileReport(...args, expectedCommunityOwnerId)
            : await fileReport(...args);
        if (!mounted.current || retired.current) return;
        if (result.ok) {
          setSent(true);
          return;
        }
        if (targetType === 'COMMUNITY' && result.code === 'ALREADY_REPORTED') {
          setAlreadyReported(true);
          return;
        }
        if (result.code === 'REPORT_WRITE_UNCONFIRMED' || result.code === 'REPORT_SCOPE_CHANGED') {
          setUnconfirmed(true);
          return;
        }
        setError(result.error ?? t('report.sendFailed'));
        lock.current = false;
      } catch {
        if (mounted.current && !retired.current) setUnconfirmed(true);
      } finally {
        if (mounted.current && !retired.current) setIsPending(false);
      }
    })();
  }

  if (!ownerMatches) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={compact ? t('report.title', { name: targetLabel }) : undefined}
        className={
          compact ? 'nx-btn-ghost px-8 text-xs' : 'nx-btn-ghost w-full justify-start px-12 text-xs'
        }
      >
        {t('report.open')}
      </button>

      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions --
          The backdrop click below is a mouse-only convenience layered on top of keyboard dismissal that
          already works: the dialog is opened with showModal(), so the platform provides Escape, focus
          trapping and inert background content itself (see the note at the top of this file). Adding a key
          handler would either duplicate Escape or bind dismissal to some other key nobody expects. The
          rule cannot see the native behaviour, so this is a false positive rather than a gap.

          The directive sits here, on the line before the element, because jsx-a11y reports these two
          rules against the *element* rather than against the offending attribute — placing it next to
          onClick suppressed nothing and was itself reported as an unused directive. */}
      <dialog
        ref={dialogRef}
        onClose={() => setOpen(false)}
        // Backdrop dismissal. The dialog element fills the backdrop area, so a click whose target is
        // the element itself rather than the inner card means the backdrop was clicked.
        onClick={(event) => {
          if (event.target === dialogRef.current) {
            setOpen(false);
          }
        }}
        aria-labelledby={`${formId}-title`}
        className="nx-card m-auto w-[min(32rem,calc(100vw-2rem))] p-0 shadow-xl backdrop:bg-overlay"
      >
        {open ? (
          <div className="p-24">
            {sent ? (
              <>
                <h2 id={`${formId}-title`} className="text-lg">
                  {t('report.sentTitle')}
                </h2>
                {/*
                Deliberately vague about the outcome. We do not say the content will be removed,
                because that is a promise a reviewer may not keep, and we do not report what we
                decided, because that is another account's enforcement history.
              */}
                <p className="mt-8 text-sm text-text-muted">
                  {targetType === 'POST' || targetType === 'PROFILE'
                    ? t('report.sentBody', { name: targetLabel })
                    : targetType === 'COMMUNITY'
                      ? t('reportHistory.communitySent')
                      : t('reportHistory.sentPrivate')}
                </p>
                <div className="mt-24 flex justify-end">
                  <button type="button" onClick={() => setOpen(false)} className="nx-btn-primary">
                    {t('common.done')}
                  </button>
                </div>
              </>
            ) : (
              <>
                <h2 id={`${formId}-title`} className="text-lg">
                  {t('report.title', { name: targetLabel })}
                </h2>
                <p className="mt-4 text-sm text-text-muted">{t('report.lead')}</p>
                {targetType === 'MESSAGE' ? (
                  <p className="mt-8 text-sm text-text-muted">
                    {t('reportHistory.messageContext')}
                  </p>
                ) : null}

                {ordered.length === 0 ? (
                  // The reasons failed to load. A form with no reasons must not look submittable, so
                  // there is no select and no submit button in this branch at all.
                  <p role="alert" className="mt-16 text-sm text-danger">
                    {t('report.reasonsError')}
                  </p>
                ) : (
                  <>
                    <div className="mt-16">
                      <label htmlFor={`${formId}-reason`} className="nx-label">
                        {t('report.reason')}
                      </label>
                      <select
                        id={`${formId}-reason`}
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                        className="nx-input"
                        disabled={isPending || unconfirmed || alreadyReported}
                      >
                        {/* An empty default rather than a preselected first reason: preselecting
                          "Adult sexual content" because it sorts first would attach a serious
                          accusation to an accidental submit. */}
                        <option value="">{t('report.chooseReason')}</option>
                        {ordered.map((option) => (
                          <option key={option.reason} value={option.reason}>
                            {reportReasonLabel(t, option.reason)}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="mt-16">
                      <label htmlFor={`${formId}-detail`} className="nx-label">
                        {t('report.detail')}{' '}
                        <span className="font-normal text-text-muted">{t('report.optional')}</span>
                      </label>
                      <textarea
                        id={`${formId}-detail`}
                        value={detail}
                        onChange={(event) => setDetail(event.target.value)}
                        rows={3}
                        disabled={isPending || unconfirmed || alreadyReported}
                        className="nx-input resize-y"
                        // Free text on purpose: a taxonomy is always incomplete, and the thing that
                        // happened may not fit one.
                        placeholder={t('report.detailPlaceholder')}
                      />
                      {detailLength > MAX_DETAIL * 0.8 ? (
                        <p
                          aria-live="polite"
                          className={`mt-4 text-xs ${detailOver ? 'text-danger' : 'text-text-muted'}`}
                        >
                          {MAX_DETAIL - detailLength}
                        </p>
                      ) : null}
                    </div>

                    {unconfirmed || alreadyReported ? (
                      <div className="mt-16 space-y-8">
                        <p role="alert" className="text-sm text-danger">
                          {t(
                            alreadyReported
                              ? 'reportHistory.communityAlreadyReported'
                              : 'reportHistory.unconfirmed',
                          )}
                        </p>
                        <a href="/settings/reports" className="nx-focusable text-sm underline">
                          {t('reportHistory.review')}
                        </a>
                      </div>
                    ) : null}
                    {error ? (
                      <p role="alert" className="mt-16 text-sm text-danger">
                        {error}
                      </p>
                    ) : null}

                    <div className="mt-24 flex justify-end gap-8">
                      <button
                        type="button"
                        onClick={() => setOpen(false)}
                        className="nx-btn-secondary"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="button"
                        onClick={submit}
                        disabled={
                          isPending || unconfirmed || alreadyReported || reason === '' || detailOver
                        }
                        className="nx-btn-primary"
                      >
                        <span aria-live="polite">
                          {isPending ? t('common.sending') : t('report.send')}
                        </span>
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        ) : null}
      </dialog>
    </>
  );
}
