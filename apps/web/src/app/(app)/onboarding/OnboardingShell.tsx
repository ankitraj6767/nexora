const STEPS = ['Welcome', 'Profile', 'People', 'Done'] as const;

/**
 * The onboarding frame: a title, a step indicator, and the step's content.
 *
 * A plain server component — the indicator is presentational and the steps are separate routes, so
 * there is no client state to hold. The current step is passed in rather than inferred, so each route
 * states plainly where it sits.
 */
export function OnboardingShell({
  step,
  title,
  description,
  children,
}: {
  step: number;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mx-auto max-w-feed space-y-16 py-16">
      <ol className="flex items-center gap-8" aria-label="Onboarding progress">
        {STEPS.map((label, index) => {
          const state = index < step ? 'done' : index === step ? 'current' : 'upcoming';
          return (
            <li key={label} className="flex flex-1 items-center gap-8">
              <span
                aria-current={state === 'current' ? 'step' : undefined}
                className={`flex size-24 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                  state === 'upcoming'
                    ? 'bg-surface-sunken text-text-subtle'
                    : 'bg-accent text-text-on-accent'
                }`}
              >
                {index + 1}
              </span>
              <span
                className={`hidden text-xs sm:inline ${
                  state === 'current' ? 'text-text' : 'text-text-muted'
                }`}
              >
                {label}
              </span>
            </li>
          );
        })}
      </ol>

      <header>
        <h1 className="text-2xl">{title}</h1>
        {description ? <p className="mt-4 text-sm text-text-muted">{description}</p> : null}
      </header>

      {children}
    </div>
  );
}
