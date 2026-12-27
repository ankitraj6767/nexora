'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { useReactionViewer } from '@/app/_post/reactions';
import { absoluteTime } from '@/lib/format';
import {
  canRequestVerification,
  verificationEvidence,
  type PageVerificationScope,
  type VerificationRow,
} from '@/lib/page-verification-receipt';
import { requestPageVerification } from './page-verification-actions';
export function VerificationPanel({
  scope,
  history,
  locale,
  header,
}: {
  scope: PageVerificationScope;
  history: VerificationRow[];
  locale: string;
  header: ReactNode;
}) {
  const t = useT(),
    actor = useReactionViewer(),
    initial = useRef(JSON.stringify(scope)),
    retired = useRef(false),
    mounted = useRef(false),
    lock = useRef(false);
  const [ready, setReady] = useState(false),
    [pending, setPending] = useState(false),
    [draft, setDraft] = useState(''),
    [error, setError] = useState<string | null>(null),
    [result, setResult] = useState<'confirmed' | 'unknown' | null>(null);
  if (actor !== scope.viewerId || initial.current !== JSON.stringify(scope)) retired.current = true;
  useEffect(() => {
    mounted.current = true;
    setReady(true);
    return () => {
      mounted.current = false;
    };
  }, []);
  const hasPending = history.some((row) => row.state === 'PENDING');
  const canSubmit = canRequestVerification(scope) && !hasPending;
  const validDraft = verificationEvidence(draft) !== null;
  const run = async () => {
    if (!mounted.current || retired.current || lock.current || !canSubmit || !validDraft) return;
    lock.current = true;
    setPending(true);
    setError(null);
    try {
      const reply = await requestPageVerification(scope, draft);
      if (!mounted.current || retired.current) return;
      if (reply.ok || reply.unconfirmed) {
        retired.current = true;
        setResult(reply.ok ? 'confirmed' : 'unknown');
        if (reply.ok) setDraft('');
        return;
      }
      setError(reply.error ?? t('pages.verification.error'));
      lock.current = false;
    } catch {
      if (mounted.current && !retired.current) {
        retired.current = true;
        setResult('unknown');
      }
    } finally {
      if (mounted.current) setPending(false);
    }
  };
  if (retired.current) {
    if (actor !== scope.viewerId || initial.current !== JSON.stringify(scope)) return null;
    return (
      <section
        role={result === 'confirmed' ? 'status' : 'alert'}
        className="nx-card p-16 space-y-8"
      >
        <p>
          {t(
            result === 'confirmed'
              ? 'pages.verification.submitted'
              : 'pages.verification.unconfirmed',
          )}
        </p>
        {result === 'unknown' ? (
          <>
            <label htmlFor="verification-retained" className="block text-xs text-text-muted">
              {t('pages.verification.evidence')}
            </label>
            <textarea
              id="verification-retained"
              className="nx-input"
              rows={5}
              value={draft}
              readOnly
            />
          </>
        ) : null}
        <a
          href={`/pages/${scope.pageId}/verification`}
          {...(result === 'unknown' ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          className="nx-btn-secondary"
        >
          {t(result === 'unknown' ? 'pages.verification.reviewNew' : 'pages.verification.review')}
        </a>
      </section>
    );
  }
  return (
    <div className="space-y-16">
      {header}
      <section className="nx-card p-16 space-y-8" aria-labelledby="verification-request-heading">
        <h2 id="verification-request-heading" className="text-base font-semibold text-text">
          {t('pages.verification.request')}
        </h2>
        {scope.verified ? (
          <p>{t('pages.verification.alreadyVerified')}</p>
        ) : scope.state !== 'PUBLISHED' ? (
          <>
            <p>{t('pages.verification.publishFirst')}</p>
            <a href={`/pages/${scope.pageId}/publication`} className="nx-btn-secondary">
              {t('pages.manage.publication')}
            </a>
          </>
        ) : hasPending ? (
          <p>{t('pages.verification.alreadyPending')}</p>
        ) : (
          <form
            className="space-y-8"
            onSubmit={(event) => {
              event.preventDefault();
              void run();
            }}
          >
            <p className="text-sm text-text-muted">{t('pages.verification.requestHint')}</p>
            <label htmlFor="verification-evidence" className="block text-xs text-text-muted">
              {t('pages.verification.evidence')}
            </label>
            <textarea
              id="verification-evidence"
              className="nx-input"
              rows={5}
              value={draft}
              disabled={!ready || pending}
              onChange={(event) => setDraft(event.target.value)}
              aria-describedby="verification-evidence-hint"
            />
            <p id="verification-evidence-hint" className="text-xs text-text-muted">
              {t('pages.verification.evidenceHint')}
            </p>
            {!validDraft ? (
              <p role="alert" className="text-xs text-danger">
                {t('pages.verification.invalidEvidence')}
              </p>
            ) : null}
            <button
              type="submit"
              className="nx-btn-primary"
              disabled={!ready || pending || !validDraft}
            >
              {pending ? t('common.saving') : t('pages.verification.submit')}
            </button>
          </form>
        )}
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
      </section>
      <section aria-labelledby="verification-history-heading" className="space-y-8">
        <h2 id="verification-history-heading" className="text-base font-semibold text-text">
          {t('pages.verification.history')}
        </h2>
        <p className="text-xs text-text-muted">{t('pages.verification.bounded')}</p>
        {history.length ? (
          <ul className="nx-card divide-y divide-border">
            {history.map((row) => (
              <li key={row.id} className="p-12 space-y-4">
                <p className="text-sm font-semibold text-text">
                  {t(
                    row.state === 'PENDING'
                      ? 'pages.verification.pending'
                      : row.state === 'APPROVED'
                        ? 'pages.verification.approved'
                        : 'pages.verification.rejected',
                  )}
                </p>
                <p className="text-xs text-text-muted">
                  {t('pages.verification.requestedAt')}{' '}
                  <time dateTime={row.createdAt}>{absoluteTime(row.createdAt, locale)}</time>
                </p>
                {row.decidedAt ? (
                  <p className="text-xs text-text-muted">
                    {t('pages.verification.decidedAt')}{' '}
                    <time dateTime={row.decidedAt}>{absoluteTime(row.decidedAt, locale)}</time>
                  </p>
                ) : null}
                {row.decisionNote ? (
                  <p className="text-sm whitespace-pre-wrap break-words text-text">
                    {row.decisionNote}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="nx-card p-16 text-sm text-text-muted">{t('pages.verification.empty')}</p>
        )}
      </section>
    </div>
  );
}
