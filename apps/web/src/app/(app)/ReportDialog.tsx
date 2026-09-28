'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { brand } from '@nexora/design-tokens';
import type { ReasonOption } from '@/lib/types';
import { useT } from '@/i18n/client';
import type { MessageKey, Translator } from '@/i18n/translate';
import { fileReport } from './report-actions';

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

/**
 * Human copy for the reasons the server currently defines.
 *
 * Transcribed from `ReportReason` and verified against a live `GET /reports/reasons`. Deliberately
 * plain and non-clinical: somebody reaching this form is often upset, and "Intimate images shared
 * without consent" is findable in a way that "NCII" is not.
 */
const KNOWN_REASONS = new Set([
  'CHILD_SAFETY',
  'TERRORISM_OR_VIOLENT_EXTREMISM',
  'NON_CONSENSUAL_INTIMATE_IMAGERY',
  'VIOLENT_THREAT',
  'HUMAN_EXPLOITATION',
  'SELF_HARM_OR_SUICIDE',
  'UNDERAGE_USER',
  'HATE_SPEECH',
  'HARASSMENT_OR_BULLYING',
  'HARASSMENT_BRIGADING',
  'HARASSMENT_BLOCK_EVASION',
  'GRAPHIC_VIOLENCE',
  'SEXUAL_SOLICITATION',
  'ADULT_SEXUAL_CONTENT',
  'MALWARE_OR_PHISHING_LINK',
  'SCAM_OR_FRAUD',
  'PRIVACY_VIOLATION',
  'ACCOUNT_COMPROMISED',
  'COORDINATED_INAUTHENTIC_BEHAVIOUR',
  'PLATFORM_MANIPULATION',
  'FAKE_ENGAGEMENT',
  'LEGAL_REMOVAL_REQUEST',
  'REGULATED_GOODS',
  'IMPERSONATION',
  'ANIMAL_ABUSE',
  'EATING_DISORDER_PROMOTION',
  'MISINFORMATION_HARMFUL',
  'CIVIC_INTEGRITY',
  'INTELLECTUAL_PROPERTY',
  'SPAM',
  'OFF_TOPIC_OR_COMMUNITY_RULE',
  'SOMETHING_ELSE',
]);

/** Sentence-cases an unknown enum value so a newly added server reason is still readable. */
function reasonLabel(t: Translator, reason: string): string {
  if (KNOWN_REASONS.has(reason)) {
    return t(`report.reasons.${reason}` as MessageKey);
  }
  const words = reason.toLowerCase().replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const MAX_DETAIL = 2000;

export function ReportDialog({
  targetType,
  targetId,
  targetLabel,
  sourceSurface,
  reasons,
  /** Offered only where blocking makes sense — never for the caller's own content. */
  offerBlock = true,
}: {
  targetType: 'POST' | 'PROFILE';
  targetId: string;
  targetLabel: string;
  sourceSurface: string;
  reasons: ReasonOption[];
  offerBlock?: boolean;
}) {
  const t = useT();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState('');
  const [alsoBlock, setAlsoBlock] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [isPending, startTransition] = useTransition();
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
  const ordered = [...reasons].sort((a, b) => {
    if (a.isCatchAll !== b.isCatchAll) {
      return Number(a.isCatchAll) - Number(b.isCatchAll);
    }
    return reasonLabel(t, a.reason).localeCompare(reasonLabel(t, b.reason));
  });

  const detailLength = Array.from(detail).length;
  const detailOver = detailLength > MAX_DETAIL;

  function submit() {
    setError(null);
    startTransition(async () => {
      const result = await fileReport(
        targetType,
        targetId,
        reason,
        detail,
        alsoBlock,
        sourceSurface,
      );
      if (result.ok) {
        setSent(true);
      } else {
        setError(result.error ?? t('report.sendFailed'));
      }
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="nx-btn-ghost w-full justify-start px-12 text-xs"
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
                {t('report.sentBody', { name: targetLabel })}
                {alsoBlock ? ` ${t('report.sentBlocked')}` : ''}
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
                    >
                      {/* An empty default rather than a preselected first reason: preselecting
                          "Adult sexual content" because it sorts first would attach a serious
                          accusation to an accidental submit. */}
                      <option value="">{t('report.chooseReason')}</option>
                      {ordered.map((option) => (
                        <option key={option.reason} value={option.reason}>
                          {reasonLabel(t, option.reason)}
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

                  {offerBlock ? (
                    <label className="mt-16 flex cursor-pointer items-start gap-8 py-8 text-sm text-text">
                      <input
                        type="checkbox"
                        checked={alsoBlock}
                        onChange={(event) => setAlsoBlock(event.target.checked)}
                        className="nx-focusable mt-4"
                      />
                      <span>
                        {t('report.alsoBlock')}
                        <span className="block text-xs text-text-muted">
                          {t('report.alsoBlockHelp', { brand: brand.name })}
                        </span>
                      </span>
                    </label>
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
                      disabled={isPending || reason === '' || detailOver}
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
      </dialog>
    </>
  );
}
