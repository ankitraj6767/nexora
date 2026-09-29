import { getT } from '@/i18n/server';
import { SkeletonForm, SkeletonPage } from '@/app/_ui/skeletons';
import { ONBOARDING_STEPS } from './OnboardingShell';

/**
 * Onboarding step skeleton, shared by every step: the progress text and dot row (the real step count, so the row
 * does not reflow), the title and lead, then a form card.
 */
export default async function OnboardingLoading() {
  const t = await getT();
  return (
    <SkeletonPage
      label={t('routeStates.loading.onboarding')}
      className="mx-auto max-w-feed space-y-16 py-16"
    >
      <div className="space-y-8">
        <div className="nx-skeleton h-12 w-80" />
        <div className="flex items-center gap-4">
          {ONBOARDING_STEPS.map((step) => (
            <div key={step.key} className="nx-skeleton h-4 flex-1 rounded-full" />
          ))}
        </div>
      </div>
      <div className="space-y-8">
        <div className="nx-skeleton h-32 w-3/4" />
        <div className="nx-skeleton h-16 w-full" />
      </div>
      <SkeletonForm fields={3} />
    </SkeletonPage>
  );
}
