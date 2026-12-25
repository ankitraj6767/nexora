'use client';

import { useActionState } from 'react';
import type { GuideStep } from '@/lib/onboarding';
import { advanceGuide, finishGuide } from './onboarding-actions';

export function OnboardingAdvance({
  step,
  skipped = false,
  leave = false,
  label,
  className,
}: {
  step: GuideStep | 'done';
  skipped?: boolean;
  leave?: boolean;
  label: string;
  className: string;
}) {
  const [state, action, pending] = useActionState(
    step === 'done' ? finishGuide : advanceGuide.bind(null, step, skipped, leave),
    {},
  );
  return (
    <form action={action}>
      {state.error ? (
        <p role="alert" className="mb-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}
      <button type="submit" className={className} disabled={pending}>
        {label}
      </button>
    </form>
  );
}
