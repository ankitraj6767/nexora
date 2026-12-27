import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import type { Read } from '@/lib/read';
import type { Incident } from '@/lib/types';
import { isUuid } from '@/lib/validate';
import { incidentView } from '../receipt';
import { checkedIncidents } from '../list-read';

export function checkedSelectedIncident(raw: unknown, incidentId: string): Incident | null {
  if (!isUuid(incidentId)) return null;
  const incident = incidentView(raw);
  if (incident?.id.toLowerCase() !== incidentId.toLowerCase()) return null;
  return checkedIncidents({ items: [incident], totalCount: null, nextCursor: null }, {})
    ? incident
    : null;
}
export async function readSelectedIncident(incidentId: string): Promise<Read<Incident>> {
  if (!isUuid(incidentId)) return { status: 'error', message: 'Invalid selected incident.' };
  try {
    const data = checkedSelectedIncident(
      await api<unknown>('/api/v1/admin/incidents/' + encodeURIComponent(incidentId), {
        expectedStatus: 200,
        cache: 'no-store',
      }),
      incidentId,
    );
    return data === null
      ? { status: 'error', message: 'The server returned an unconfirmed incident. Try again.' }
      : { status: 'ok', data };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'forbidden' };
      if (error.status === 404) return { status: 'not-found' };
      return { status: 'error', message: error.message, requestId: error.requestId };
    }
    return { status: 'error', message: 'The incident is unavailable. Try again.' };
  }
}
