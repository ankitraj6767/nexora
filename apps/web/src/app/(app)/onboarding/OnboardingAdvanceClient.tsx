'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { useT } from '@/i18n/client';
import { useAnalytics } from '@/app/_analytics/AnalyticsProvider';
import { WEB_ONBOARDING, type GuideStep } from '@/lib/onboarding';
import { advanceGuide, finishGuide, type GuideOwner } from './onboarding-actions';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
import { ConfirmedGuideLink } from './ConfirmedGuideLink';

// Skip and Continue may be separate controls on the same guide document. One exact
// owner/session/step attempt owns the document until ordinary navigation or review.
const attemptedSteps = new Set<string>();

export function OnboardingAdvanceClient({
  owner,
  step,
  skipped = false,
  leave = false,
  label,
  className,
}: {
  owner: GuideOwner;
  step: GuideStep | 'done';
  skipped?: boolean;
  leave?: boolean;
  label: string;
  className: string;
}) {
  const t = useT();
  const { track } = useAnalytics();
  const [accepted, setAccepted] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [retired, setRetired] = useState(false);
  const [pending, startTransition] = useTransition();
  const locked = useRef(false),
    retiredRef = useRef(false),
    mounted = useRef(true);
  const href =
    step === 'done'
      ? '/onboarding/done'
      : (WEB_ONBOARDING.find((item) => item.key === step)?.href ?? '/onboarding');
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, [owner.userId, owner.binding, step]);
  function retire(message?: string) {
    retiredRef.current = true;
    if (mounted.current) {
      setRetired(true);
      setError(message ?? t('onboarding.guideUnconfirmed'));
    }
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (locked.current || retiredRef.current || accepted) return;
    const scopeKey = owner.userId + ':' + owner.binding + ':' + step;
    if (attemptedSteps.has(scopeKey)) {
      retire();
      return;
    }
    attemptedSteps.add(scopeKey);
    locked.current = true;
    const pathname = window.location.pathname;
    const current = () => mounted.current && window.location.pathname === pathname;
    startTransition(async () => {
      try {
        const result =
          step === 'done'
            ? await finishGuide(owner)
            : await advanceGuide(owner, step, skipped, leave);
        if (!current()) return;
        if (!result.ok) {
          retire(result.error);
          return;
        }
        if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) {
          retire();
          return;
        }
        if (current()) {
          if (step === 'done' && result.newlyCompleted === true) {
            try {
              track('onboarding_completed', {});
            } catch {
              /* Analytics never controls navigation. */
            }
          }
          retiredRef.current = true;
          setAccepted(result.next);
        }
      } catch {
        if (current()) retire();
      } finally {
        locked.current = false;
      }
    });
  }
  if (accepted)
    return <ConfirmedGuideLink destination={accepted} label={label} className={className} />;
  return (
    <form method="post" onSubmit={submit}>
      {error ? (
        <p role="alert" className="mb-8 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {retired ? (
        <a href={href} className="nx-btn-secondary">
          {t('onboarding.reviewGuide')}
        </a>
      ) : null}
      <button type="submit" className={className} disabled={pending || retired}>
        {label}
      </button>
    </form>
  );
}
