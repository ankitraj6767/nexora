import { OnboardingAdvance } from './OnboardingAdvance';
import {
  type GuideStep,
  type OnboardingView,
  WEB_ONBOARDING,
  validOnboarding,
} from '@/lib/onboarding';
import { api } from '@/lib/api';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import { ownListScope } from '../settings/own-list-scope';

/**
 * The onboarding frame: a step indicator, a title, the step's content, and the step's way out.
 *
 * <h2>Every step is skippable</h2>
 * None of these steps is required to use the product, and forcing any of them is how an onboarding funnel
 * loses people. So each step has a Skip link to the next step alongside its own primary action — rendered by
 * the shell, so no step can forget it.
 *
 * <h2>Progress</h2>
 * "Step 3 of 8" as text (announced once, as the start of the page), plus the dot row for sighted readers with
 * `aria-current="step"` on the current one. The dots' labels are hidden below `sm` for width; the text is not.
 *
 * <h2>Analytics</h2>
 * Completion is explicit and emitted only after an acknowledged newly-completed server receipt.
 */
export const ONBOARDING_STEPS: { key: string; href: string; label: MessageKey }[] = [
  { key: 'welcome', href: '/onboarding', label: 'onboarding.welcome' },
  // Straight after welcome, so every later step already renders in the language chosen here.
  { key: 'languages', href: '/onboarding/languages', label: 'onboarding.language' },
  { key: 'profile', href: '/onboarding/profile', label: 'onboarding.profile' },
  { key: 'photo', href: '/onboarding/photo', label: 'onboarding.photo' },
  // Before people and communities, so what somebody picks can inform the suggestions that follow.
  { key: 'interests', href: '/onboarding/interests', label: 'onboarding.interests' },
  { key: 'people', href: '/onboarding/people', label: 'onboarding.people' },
  { key: 'communities', href: '/onboarding/communities', label: 'onboarding.communities' },
  { key: 'privacy', href: '/onboarding/privacy', label: 'onboarding.privacy' },
  { key: 'notifications', href: '/onboarding/notifications', label: 'onboarding.notifications' },
  { key: 'done', href: '/onboarding/done', label: 'onboarding.done' },
];

export function nextStep(key: string): string {
  const index = ONBOARDING_STEPS.findIndex((step) => step.key === key);
  return ONBOARDING_STEPS[index + 1]?.href ?? '/feed';
}

export async function OnboardingShell({
  step,
  title,
  description,
  children,
  skip = true,
}: {
  /** The step's key in `ONBOARDING_STEPS`. */
  step: GuideStep | 'done';
  title: string;
  description?: string;
  children: React.ReactNode;
  /** False on the last step, which has nothing after it to skip to. */
  skip?: boolean;
}) {
  const [t, owner] = await Promise.all([getT(), ownListScope()]);
  let complete = false;
  const native = owner
    ? await api<OnboardingView>('/api/v1/users/me/onboarding', {
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
        boundedJsonBytes: 65536,
        onHeaders(headers) {
          complete =
            !headers.has('content-range') &&
            headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
        },
      }).catch(() => null)
    : null;
  const receipt = complete ? native : null;
  const resolved = new Set(
    validOnboarding(receipt) ? [...receipt.completedSteps, ...receipt.skippedSteps] : [],
  );

  const index = Math.max(
    0,
    ONBOARDING_STEPS.findIndex((candidate) => candidate.key === step),
  );
  const total = ONBOARDING_STEPS.length;

  return (
    <div className="mx-auto max-w-feed space-y-16 py-16">
      <div>
        <p className="mb-8 text-xs font-medium text-text-muted">
          {t('onboarding.progress', { step: index + 1, total })}
        </p>
        <ol className="flex items-center gap-4" aria-label={t('onboarding.progressLabel')}>
          {ONBOARDING_STEPS.map((candidate, position) => {
            const guide = WEB_ONBOARDING.find(({ key }) => key === candidate.key);
            const done = guide
              ? guide.steps.every((step) => resolved.has(step))
              : validOnboarding(receipt) && receipt.state === 'COMPLETED';
            const state = position === index ? 'current' : done ? 'done' : 'upcoming';
            return (
              <li key={candidate.key} className="flex min-w-0 flex-1 flex-col gap-4">
                <span
                  aria-hidden="true"
                  className={`h-4 rounded-full ${
                    state === 'upcoming' ? 'bg-surface-sunken' : 'bg-accent'
                  }`}
                />
                <span
                  aria-current={state === 'current' ? 'step' : undefined}
                  className={`hidden truncate text-2xs sm:block ${
                    state === 'current' ? 'font-semibold text-text' : 'text-text-muted'
                  }`}
                >
                  {t(candidate.label)}
                  <span className="sr-only">{state === 'done' ? ' ✓' : ''}</span>
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <header>
        <h1 className="text-2xl">{title}</h1>
        {description ? <p className="mt-4 text-sm text-text-muted">{description}</p> : null}
      </header>
      {children}
      {skip ? (
        <div className="flex justify-end">
          {step !== 'done' ? (
            <OnboardingAdvance
              owner={owner}
              step={step}
              skipped
              label={t('common.skipForNow')}
              className="nx-btn-ghost px-12"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
