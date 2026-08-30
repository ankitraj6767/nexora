'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { brand } from '@nexora/design-tokens';
import type { ReasonOption } from '@/lib/types';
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
const REASON_LABELS: Record<string, string> = {
  CHILD_SAFETY: 'Child safety',
  TERRORISM_OR_VIOLENT_EXTREMISM: 'Terrorism or violent extremism',
  NON_CONSENSUAL_INTIMATE_IMAGERY: 'Intimate images shared without consent',
  VIOLENT_THREAT: 'Violent threat',
  HUMAN_EXPLOITATION: 'Human exploitation or trafficking',
  SELF_HARM_OR_SUICIDE: 'Self-harm or suicide',
  UNDERAGE_USER: 'This account belongs to a child',
  HATE_SPEECH: 'Hate speech',
  HARASSMENT_OR_BULLYING: 'Harassment or bullying',
  HARASSMENT_BRIGADING: 'Coordinated harassment',
  HARASSMENT_BLOCK_EVASION: 'Evading a block',
  GRAPHIC_VIOLENCE: 'Graphic violence',
  SEXUAL_SOLICITATION: 'Sexual solicitation',
  ADULT_SEXUAL_CONTENT: 'Adult sexual content',
  MALWARE_OR_PHISHING_LINK: 'Malware or phishing link',
  SCAM_OR_FRAUD: 'Scam or fraud',
  PRIVACY_VIOLATION: 'Shares private information',
  ACCOUNT_COMPROMISED: 'This account has been hacked',
  COORDINATED_INAUTHENTIC_BEHAVIOUR: 'Coordinated inauthentic behaviour',
  PLATFORM_MANIPULATION: 'Platform manipulation',
  FAKE_ENGAGEMENT: 'Fake likes, followers or views',
  LEGAL_REMOVAL_REQUEST: 'Legal removal request',
  REGULATED_GOODS: 'Regulated or illegal goods',
  IMPERSONATION: 'Impersonation',
  ANIMAL_ABUSE: 'Animal abuse',
  EATING_DISORDER_PROMOTION: 'Promoting an eating disorder',
  MISINFORMATION_HARMFUL: 'Harmful false information',
  CIVIC_INTEGRITY: 'Election or civic misinformation',
  INTELLECTUAL_PROPERTY: 'Copyright or trademark',
  SPAM: 'Spam',
  OFF_TOPIC_OR_COMMUNITY_RULE: 'Breaks a community rule',
  SOMETHING_ELSE: 'Something else',
};

/** Sentence-cases an unknown enum value so a newly added server reason is still readable. */
function reasonLabel(reason: string): string {
  const known = REASON_LABELS[reason];
  if (known) {
    return known;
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
    return reasonLabel(a.reason).localeCompare(reasonLabel(b.reason));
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
        setError(result.error ?? 'We could not send that report.');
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
        Report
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
                Thanks — we have it
              </h2>
              {/*
                Deliberately vague about the outcome. We do not say the content will be removed,
                because that is a promise a reviewer may not keep, and we do not report what we
                decided, because that is another account's enforcement history.
              */}
              <p className="mt-8 text-sm text-text-muted">
                A reviewer will look at this. {targetLabel} will not be told who reported them.
                {alsoBlock ? ' You have also blocked them.' : ''}
              </p>
              <div className="mt-24 flex justify-end">
                <button type="button" onClick={() => setOpen(false)} className="nx-btn-primary">
                  Done
                </button>
              </div>
            </>
          ) : (
            <>
              <h2 id={`${formId}-title`} className="text-lg">
                Report {targetLabel}
              </h2>
              <p className="mt-4 text-sm text-text-muted">
                Tell us what is wrong. Reports are never shown to the person you are reporting.
              </p>

              {ordered.length === 0 ? (
                // The reasons failed to load. A form with no reasons must not look submittable, so
                // there is no select and no submit button in this branch at all.
                <p role="alert" className="mt-16 text-sm text-danger">
                  We could not load the list of reasons, so this form is not ready. Close this and
                  try again in a moment.
                </p>
              ) : (
                <>
                  <div className="mt-16">
                    <label htmlFor={`${formId}-reason`} className="nx-label">
                      Reason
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
                      <option value="">Choose a reason…</option>
                      {ordered.map((option) => (
                        <option key={option.reason} value={option.reason}>
                          {reasonLabel(option.reason)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="mt-16">
                    <label htmlFor={`${formId}-detail`} className="nx-label">
                      Anything else? <span className="font-normal text-text-muted">(optional)</span>
                    </label>
                    <textarea
                      id={`${formId}-detail`}
                      value={detail}
                      onChange={(event) => setDetail(event.target.value)}
                      rows={3}
                      className="nx-input resize-y"
                      // Free text on purpose: a taxonomy is always incomplete, and the thing that
                      // happened may not fit one.
                      placeholder="In your own words."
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
                        Also block them
                        <span className="block text-xs text-text-muted">
                          You will not see each other anywhere on {brand.name}. You can undo this in
                          settings.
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
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={submit}
                      disabled={isPending || reason === '' || detailOver}
                      className="nx-btn-primary"
                    >
                      <span aria-live="polite">{isPending ? 'Sending…' : 'Send report'}</span>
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
