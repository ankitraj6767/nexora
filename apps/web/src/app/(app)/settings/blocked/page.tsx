import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { ApiError } from '@/lib/api';
import { BlockedRows } from './BlockedRows';
import { readBlockedPage, type BlockedPageData } from './blocked-page-read';
import { verifyCurrentStepUpScope } from '../security/step-up-actions';
import { ownListScope } from '../own-list-scope';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('settings.blocked') };
}

/**
 * The accounts you have blocked.
 *
 * <h2>Why this screen has to exist</h2>
 * Blocking is bidirectional and the gate does not care which side is asking, so a blocked account's
 * profile returns 404 to the blocker too. Without this list there is no surface anywhere that can name
 * the people you have blocked, and no way to undo one short of remembering a raw UUID — blocking would be
 * a door that only opens one way. The API endpoint was added for exactly this reason.
 *
 * <h2>The names may not resolve, and that is expected</h2>
 * `GET /graph/blocks` returns ids and timestamps only, and `GET /users/summaries` runs the profile gate —
 * which refuses a blocked pair. So hydration will frequently return nothing for these ids, and rows
 * render as unavailable while still offering unblock.
 *
 * That is not a bug to route around: it is the block working. The unblock control is keyed by the id from
 * the block list rather than by anything hydration returned, so it works regardless of whether a name
 * could be shown. Making the row's *button* independent of the row's *label* is the detail that keeps this
 * screen functional.
 */
export default async function BlockedPage() {
  const t = await getT();
  const owner = await ownListScope();
  let page: BlockedPageData | null = null;
  let error: string | null = null;
  try {
    if (!owner) throw new Error('Own list unavailable');
    const owned = await readBlockedPage(null);
    if (!(await verifyCurrentStepUpScope(owner.userId, owner.binding)).ok)
      throw new Error('Own list unavailable');
    page = owned;
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('settings.blockedPage.loadError');
  }

  return (
    <div className="space-y-16">
      <div>
        <Link
          href="/settings"
          className="nx-focusable rounded-sm text-sm text-text-muted hover:underline"
        >
          <span aria-hidden="true">← </span>
          {t('settings.back')}
        </Link>
        <h1 className="mt-4 text-xl">{t('settings.blocked')}</h1>
        <p className="mt-4 text-sm text-text-muted">{t('settings.blockedPage.lead')}</p>
      </div>

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href="/settings/blocked" className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {page?.rows.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('settings.blockedPage.empty')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {t('settings.blockedPage.emptyBody')}
          </p>
        </div>
      ) : null}

      {page && owner && page.rows.length > 0 ? (
        <BlockedRows key={owner.userId + ':' + owner.binding} owner={owner} initial={page} />
      ) : null}
    </div>
  );
}
