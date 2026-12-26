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

/** A complete native own row confirms that a bodyless DELETE really revoked the exact rendered link. */
export async function readRevokedInvite(inviteId: string, cursor?: string): Promise<boolean> {
  if (
    !UUID.test(inviteId) ||
    (cursor !== undefined && (typeof cursor !== 'string' || cursor.length > 4096))
  )
    return false;
  let complete = false;
  const query = new URLSearchParams({ limit: '20' });
  if (cursor) query.set('cursor', cursor);
  const page = await api<Page<InviteView>>(`/api/v1/invites?${query.toString()}`, {
    expectedStatus: 200,
    noRetry: true,
    rejectRedirect: true,
    boundedJsonBytes: 65536,
    signal: AbortSignal.timeout(5000),
    onHeaders(headers) {
      complete =
        !headers.has('content-range') &&
        headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
    },
  });
  if (!complete || !page || !Array.isArray(page.items)) return false;
  const exact = page.items.filter((row) => row?.id === inviteId);
  return (
    exact.length === 1 &&
    exact[0]?.status === 'REVOKED' &&
    typeof exact[0].revokedAt === 'string' &&
    Number.isFinite(Date.parse(exact[0].revokedAt))
  );
}
