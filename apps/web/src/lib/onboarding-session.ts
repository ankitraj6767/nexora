import { api, ApiError } from './api';
import { type OnboardingView, resumeOnboarding, validOnboarding } from './onboarding';

/** An optional guide must never turn a successful login into a failure. Only a confirmed
 * in-progress receipt changes the destination; pre-existing accounts remain on the feed. */
export async function returningOnboardingDestination(): Promise<string> {
  try {
    const view = await api<OnboardingView>('/api/v1/users/me/onboarding');
    return validOnboarding(view) ? resumeOnboarding(view) : '/feed';
  } catch {
    return '/feed';
  }
}

/** After genuine signup verification, enable the guide, without losing the authenticated
 * session if an older server or outage cannot store progress yet. Welcome can retry explicitly. */
export async function signupOnboardingDestination(): Promise<string> {
  try {
    const view = await api<OnboardingView>('/api/v1/users/me/onboarding/start', {
      method: 'POST',
      expectedStatus: 200,
    });
    if (validOnboarding(view)) {
      if (view.state === 'COMPLETED') return '/feed';
      if (view.state === 'IN_PROGRESS') return resumeOnboarding(view);
    }
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 404) return '/onboarding';
  }
  return '/onboarding';
}
