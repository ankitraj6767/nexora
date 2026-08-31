'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { updateProfile } from '../settings/settings-actions';
import type { ActionResult } from '../actions';

/**
 * The profile step of onboarding.
 *
 * Reuses the same `updateProfile` action the settings screen uses — there is one profile write path,
 * not an onboarding-specific copy that could drift. On success it advances to the people step. The
 * step is skippable: none of these fields is required to use the product, and forcing them is how an
 * onboarding funnel loses people.
 */
export function OnboardingProfileForm({ handle }: { handle?: string }) {
  const router = useRouter();
  const [state, action, pending] = useActionState<ActionResult, FormData>(updateProfile, {
    ok: false,
  });

  useEffect(() => {
    if (state.ok) {
      router.push('/onboarding/people');
    }
  }, [state.ok, router]);

  return (
    <form action={action} className="nx-card space-y-16 p-16" noValidate>
      {handle ? <input type="hidden" name="handle" value={handle} /> : null}

      {state.error ? (
        <p role="alert" className="rounded-md bg-danger-subtle px-12 py-8 text-sm text-danger">
          {state.error}
        </p>
      ) : null}

      <div>
        <label htmlFor="bio" className="nx-label">
          Bio
        </label>
        <textarea
          id="bio"
          name="bio"
          rows={3}
          className="nx-input resize-y"
          placeholder="A sentence about you"
        />
      </div>

      <div className="grid gap-16 sm:grid-cols-2">
        <div>
          <label htmlFor="pronouns" className="nx-label">
            Pronouns <span className="font-normal text-text-subtle">(optional)</span>
          </label>
          <input id="pronouns" name="pronouns" className="nx-input" placeholder="e.g. she/her" />
        </div>
        <div>
          <label htmlFor="locationText" className="nx-label">
            Location <span className="font-normal text-text-subtle">(optional)</span>
          </label>
          <input id="locationText" name="locationText" className="nx-input" placeholder="City" />
        </div>
      </div>

      <div className="flex items-center justify-between gap-8">
        <button
          type="button"
          onClick={() => router.push('/onboarding/people')}
          className="nx-btn-ghost px-12"
        >
          Skip
        </button>
        <button type="submit" className="nx-btn-primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save and continue'}
        </button>
      </div>
    </form>
  );
}
