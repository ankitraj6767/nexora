import { api } from '@/lib/api';
import type { InviteView, Page, ProfileView } from '@/lib/types';

export interface InviteListRead {
  page: Page<InviteView> | null;
  error?: string;
}

export type InviteListRecovery = (inviteId: string) => Promise<Page<InviteView> | null>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function projectInvitePage(page: Page<InviteView>): Page<InviteView> {
  const items = page.items.map(
    ({ id, maxUses, useCount, expiresAt, revokedAt, createdAt, status }) => ({
      id,
      maxUses,
      useCount,
      expiresAt,
      revokedAt,
      createdAt,
      status,
    }),
  );
  return { items, nextCursor: page.nextCursor, totalCount: page.totalCount };
}

/** Only the first page can be refreshed after mint, and only for its original owner and exact mint. */
export async function recoverOwnedInviteList(
  originalOwner: string | null,
  inviteId: string,
): ReturnType<InviteListRecovery> {
  if (!originalOwner || typeof inviteId !== 'string' || !UUID.test(inviteId)) return null;
  // Do not rotate cookies in this optional action. Both reads use this request's same access cookie and
  // fail on any authentication error, including expiry between the identity check and owner-only list GET.
  const options = { noRetry: true, signal: AbortSignal.timeout(5_000) };
  try {
    const me = await api<ProfileView>('/api/v1/users/me', options);
    if (me?.userId !== originalOwner) return null;
    const page = await api<Page<InviteView>>('/api/v1/invites?limit=20', options);
    if (!page?.items.some((item) => item.id === inviteId)) return null;
    return projectInvitePage(page);
  } catch {
    return null;
  }
}
