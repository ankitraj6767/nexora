/** Stable USER_FLOWS vocabulary, in the order of the web-visible screens. Contacts (11)
 * is not a web screen; do not fabricate a receipt for it. Signup and verification are outside the guide.
 */
export const WEB_ONBOARDING = [
  { key: 'welcome', href: '/onboarding', steps: [1] },
  { key: 'languages', href: '/onboarding/languages', steps: [9] },
  { key: 'profile', href: '/onboarding/profile', steps: [4, 5, 7, 10] },
  { key: 'photo', href: '/onboarding/photo', steps: [6] },
  { key: 'interests', href: '/onboarding/interests', steps: [8] },
  { key: 'people', href: '/onboarding/people', steps: [12] },
  { key: 'communities', href: '/onboarding/communities', steps: [13] },
  { key: 'privacy', href: '/onboarding/privacy', steps: [14] },
  { key: 'notifications', href: '/onboarding/notifications', steps: [15] },
] as const;

export type GuideStep = (typeof WEB_ONBOARDING)[number]['key'];
export type OnboardingView = {
  state: 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED';
  currentStep: number;
  completedSteps: number[];
  skippedSteps: number[];
  newlyCompleted: boolean;
};

export function resumeOnboarding(view: OnboardingView | null): string {
  if (view?.state !== 'IN_PROGRESS') return '/feed';
  const resolved = new Set([...view.completedSteps, ...view.skippedSteps]);
  return (
    WEB_ONBOARDING.find(({ steps }) => steps.some((step) => !resolved.has(step)))?.href ??
    '/onboarding/done'
  );
}

export function validOnboarding(value: unknown): value is OnboardingView {
  if (!value || typeof value !== 'object') return false;
  const object = value as Partial<OnboardingView>;
  return (
    ['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED'].includes(object.state ?? '') &&
    Number.isInteger(object.currentStep) &&
    Array.isArray(object.completedSteps) &&
    object.completedSteps.every(Number.isInteger) &&
    Array.isArray(object.skippedSteps) &&
    object.skippedSteps.every(Number.isInteger) &&
    typeof object.newlyCompleted === 'boolean'
  );
}
