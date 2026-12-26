import { validOnboarding, type GuideStep } from '@/lib/onboarding';
import { api } from '@/lib/api';
import { verifyCurrentStepUpScope } from '../settings/security/step-up-actions';
import { getT } from '@/i18n/server';
import { ownListScope } from '../settings/own-list-scope';
import type { GuideOwner } from './onboarding-actions';
import { OnboardingAdvanceClient } from './OnboardingAdvanceClient';

/** The rendered owner/session is captured on the server, not supplied from a later caller. */
export async function OnboardingAdvance({
  owner,
  step,
  skipped = false,
  leave = false,
  label,
  className,
}: {
  owner?: GuideOwner | null;
  step: GuideStep | 'done';
  skipped?: boolean;
  leave?: boolean;
  label: string;
  className: string;
}) {
  const scope = owner === undefined ? await ownListScope() : owner;
  if (!scope)
    return (
      <p role="alert" className="text-sm text-danger">
        {(await getT())('onboarding.guideUnconfirmed')}
      </p>
    );
  // An explicit review after a lost Finish receipt is a read-only reconciliation. If the
  // server confirms the guide was already completed, do not dispatch another completion.
  if (step === 'done') {
    try {
      let whole = false;
      const view = await api<unknown>('/api/v1/users/me/onboarding', {
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        boundedJsonBytes: 65536,
        onHeaders(headers) {
          whole =
            !headers.has('content-range') &&
            headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
        },
      });
      if (
        !whole ||
        !validOnboarding(view) ||
        !(await verifyCurrentStepUpScope(scope.userId, scope.binding)).ok
      )
        throw new Error('Guide unavailable');
      if (view.state === 'COMPLETED') {
        if (view.currentStep !== 15) throw new Error('Guide unavailable');
        return (
          <a href="/feed" className={className}>
            {label}
          </a>
        );
      }
    } catch {
      const t = await getT();
      return (
        <div>
          <p role="alert" className="text-sm text-danger">
            {t('onboarding.guideUnconfirmed')}
          </p>
          <a href="/onboarding/done" className="nx-btn-secondary">
            {t('onboarding.reviewGuide')}
          </a>
        </div>
      );
    }
  }
  return (
    <OnboardingAdvanceClient
      key={scope.userId + ':' + scope.binding + ':' + step}
      owner={scope}
      step={step}
      skipped={skipped}
      leave={leave}
      label={label}
      className={className}
    />
  );
}
