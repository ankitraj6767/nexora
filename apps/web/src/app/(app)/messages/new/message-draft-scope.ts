import { api, ApiError } from '@/lib/api';
import type { ProfileView } from '@/lib/types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export async function messageDraftScope(
  expectedViewerId: string,
): Promise<'current' | 'changed' | 'unavailable'> {
  if (typeof expectedViewerId !== 'string' || !UUID.test(expectedViewerId)) return 'changed';
  try {
    const me = await api<ProfileView>('/api/v1/users/me');
    return me?.userId === expectedViewerId ? 'current' : 'changed';
  } catch (error) {
    return error instanceof ApiError && [401, 403].includes(error.status)
      ? 'changed'
      : 'unavailable';
  }
}
