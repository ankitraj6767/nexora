import { api } from './api';
import type { ProfileView } from './types';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function verifyCurrentPostOwner(postId: string, viewerId: string): Promise<boolean> {
  if (
    typeof postId !== 'string' ||
    !UUID.test(postId) ||
    typeof viewerId !== 'string' ||
    !UUID.test(viewerId)
  )
    return false;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    return me?.userId === viewerId;
  } catch {
    return false;
  }
}
