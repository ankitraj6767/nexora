import Link from 'next/link';
import type { Metadata } from 'next';
import { getT } from '@/i18n/server';
import { api, ApiError } from '@/lib/api';
import { hydratePeople } from '@/lib/people';
import type { BlockedView, ProfileSummary } from '@/lib/types';
import { PersonRow } from '../../PersonRow';
import { UnblockButton } from './UnblockButton';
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
  let blocks: BlockedView[] | null = null;
  let error: string | null = null;

  try {
    if (!owner) throw new Error('Own list unavailable');
    let whole = false;
    const data = await api<unknown>('/api/v1/graph/blocks?limit=100', {
      expectedStatus: 200,
      noRetry: true,
      rejectRedirect: true,
      boundedJsonBytes: 65536,
      onHeaders(headers) {
        whole =
          !headers.has('content-range') &&
          headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/json';
      },
    });
    if (!whole || !Array.isArray(data) || data.length > 100)
      throw new Error('Own block list unavailable');
    const seen = new Set<string>();
    blocks = data.map((value: unknown) => {
      if (!value || typeof value !== 'object') throw new Error('Own block row unavailable');
      const row = value as Record<string, unknown>;
      if (
        typeof row.userId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.userId) ||
        seen.has(row.userId) ||
        typeof row.since !== 'string' ||
        !Number.isFinite(Date.parse(row.since))
      )
        throw new Error('Own block row unavailable');
      seen.add(row.userId);
      return { userId: row.userId, since: row.since };
    });
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t('settings.blockedPage.loadError');
  }

  // Attempted anyway. Some blocked accounts may still resolve depending on how the gate orders its
  // checks, and a name is better than "Not available" whenever one is available.
  // Typed explicitly. A bare `new Map()` infers `Map<any, any>`, which made every `people.get(...)`
  // below an `any` and silently switched off type checking on the row props — the exact hole brief §78
  // forbids, found by the linter the first time it ran.
  const people: Map<string, ProfileSummary> = blocks
    ? await hydratePeople(blocks.map((block) => block.userId))
    : new Map<string, ProfileSummary>();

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

      {blocks?.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t('settings.blockedPage.empty')}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {t('settings.blockedPage.emptyBody')}
          </p>
        </div>
      ) : null}

      {blocks && owner && blocks.length > 0 ? (
        <>
          <ul className="nx-card divide-y divide-border">
            {blocks.map((block) => {
              const summary = people.get(block.userId);
              // This is the caller's own block record, not a profile-derived action. The server
              // authorizes the removal; it must stay reachable even when hydration hides the profile.
              const action = (
                <UnblockButton
                  key={owner.userId + ':' + owner.binding + ':' + block.userId}
                  owner={owner}
                  targetId={block.userId}
                />
              );
              return (
                <li key={block.userId}>
                  <PersonRow
                    summary={summary}
                    since={block.since}
                    sinceLabel={t('settings.blockedPage.since')}
                    action={action}
                    unavailableAction={action}
                    stackActionOnMobile
                  />
                </li>
              );
            })}
          </ul>

          <p className="text-xs text-text-subtle">{t('settings.blockedPage.footer')}</p>
        </>
      ) : null}
    </div>
  );
}
