import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { checkedPreferences, currentReviewer, type Preference } from './preferences';
export const WELLBEING_PATH = '/api/v1/moderation/wellbeing/opt-outs';
export const READ = { expectedStatus: 200, cache: 'no-store' as const };
export type WellbeingRead =
  | { status: 'ready'; actorId: string; preferences: Preference[] }
  | { status: 'denied' | 'unavailable' };
export async function readWellbeing(expectedActorId?: string): Promise<WellbeingRead> {
  try {
    const actorId = currentReviewer(await api<unknown>('/api/v1/users/me', READ));
    if (!actorId || (expectedActorId !== undefined && actorId !== expectedActorId))
      return { status: 'unavailable' };
    const preferences = checkedPreferences(await api<unknown>(WELLBEING_PATH, READ));
    return preferences !== null
      ? { status: 'ready', actorId, preferences }
      : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
    }
    return { status: 'unavailable' };
  }
}
