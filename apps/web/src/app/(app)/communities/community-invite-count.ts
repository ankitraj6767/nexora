import { api } from '@/lib/api';
import type { InviteCount } from '@/lib/types';

/** An absent, malformed or denied badge is unknown, never a confirmed zero. */
export async function readCommunityInviteCount(): Promise<number | null> {
  try {
    const count = await api<InviteCount>('/api/v1/communities/invites/count', {
      expectedStatus: 200,
    });
    return Number.isSafeInteger(count?.pending) && count.pending >= 0 ? count.pending : null;
  } catch {
    return null;
  }
}
