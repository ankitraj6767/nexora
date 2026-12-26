'use server';
import { ApiError } from '@/lib/api';
import { getT } from '@/i18n/server';
import type { OwnListScope } from '../own-list-scope';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { blockCursor, type BlockCursor } from './blocked-cursor';
import { readBlockedPage, type BlockedPageData } from './blocked-page-read';

type Result = { ok: true; page: BlockedPageData } | { ok: false; error: string; stale?: boolean };
export async function loadOwnBlocksPage(owner: OwnListScope, cursor: BlockCursor): Promise<Result> {
  const t = await getT();
  const stale = {
    ok: false as const,
    error: t('settings.ownLists.changeUnconfirmed'),
    stale: true,
  };
  try {
    if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) return stale;
    const edge = blockCursor(cursor);
    if (!edge || edge === 'invalid')
      return { ok: false, error: t('settings.ownLists.loadMoreFailed') };
    const page = await readBlockedPage(edge);
    if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok) return stale;
    return { ok: true, page };
  } catch (error) {
    if (error instanceof ApiError && [401, 403].includes(error.status)) return stale;
    return { ok: false, error: t('settings.ownLists.loadMoreFailed') };
  }
}
