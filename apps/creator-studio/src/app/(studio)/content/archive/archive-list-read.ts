import { api, ApiError, redirectUnauthenticated } from '@/lib/api';
import { ownAuthorId } from '../post-receipt';
import { checkedArchivePage, validArchiveCursor, type ArchiveRow } from './archive-receipt';
export type ArchiveRead =
  | { status: 'ready'; items: ArchiveRow[]; nextCursor: string | null }
  | { status: 'invalid' | 'denied' | 'unavailable' };
const READ = { expectedStatus: 200, cache: 'no-store' } as const;
export async function readOwnArchive(cursor: unknown): Promise<ArchiveRead> {
  if (cursor !== undefined && !validArchiveCursor(cursor)) return { status: 'invalid' };
  try {
    const owner = ownAuthorId(await api<unknown>('/api/v1/users/me', READ));
    if (!owner) return { status: 'unavailable' };
    const query = new URLSearchParams({ limit: '20' });
    if (cursor !== undefined) query.set('cursor', cursor);
    const page = checkedArchivePage(
      await api<unknown>('/api/v1/posts/archived?' + query.toString(), READ),
      owner,
      cursor,
    );
    return page ? { status: 'ready', ...page } : { status: 'unavailable' };
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.isUnauthenticated) await redirectUnauthenticated();
      if (error.isForbidden) return { status: 'denied' };
      if (error.code === 'INVALID_CURSOR' && cursor !== undefined) return { status: 'invalid' };
      if (error.status >= 500) return { status: 'unavailable' };
    }
    if (error instanceof TypeError) return { status: 'unavailable' };
    throw error;
  }
}
