import Link from 'next/link';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import { ApiError } from '@/lib/api';
import { fetchOwnListPage, type OwnListKind, type OwnListPage as Page } from './own-lists';
import { OwnListRows } from './OwnListRows';
import { ownListScope, type OwnListScope } from './own-list-scope';

/**
 * The shell shared by the muted, restricted and close-friends settings screens: heading, lead, and the three
 * states a list can be in — failed (with a retry), empty, or rows.
 *
 * One component for three routes for the same reason `GraphListPage` is one: they differ only in endpoint and copy,
 * and are identical in the parts that are easy to get wrong.
 */

const COPY = {
  muted: {
    href: '/settings/muted',
    title: 'settings.muted',
    lead: 'settings.mutedPage.lead',
    loadError: 'settings.mutedPage.loadError',
    empty: 'settings.mutedPage.empty',
    emptyBody: 'settings.mutedPage.emptyBody',
  },
  restricted: {
    href: '/settings/restricted',
    title: 'settings.restricted',
    lead: 'settings.restrictedPage.lead',
    loadError: 'settings.restrictedPage.loadError',
    empty: 'settings.restrictedPage.empty',
    emptyBody: 'settings.restrictedPage.emptyBody',
  },
  closeFriends: {
    href: '/settings/close-friends',
    title: 'settings.closeFriends',
    lead: 'settings.closeFriendsPage.lead',
    loadError: 'settings.closeFriendsPage.loadError',
    empty: 'settings.closeFriendsPage.empty',
    emptyBody: 'settings.closeFriendsPage.emptyBody',
  },
} as const satisfies Record<
  OwnListKind,
  { href: string } & Record<'title' | 'lead' | 'loadError' | 'empty' | 'emptyBody', MessageKey>
>;

export async function OwnListPage({
  kind,
  owner,
  children,
}: {
  kind: OwnListKind;
  owner?: OwnListScope | null;
  /** Rendered between the lead and the list; the close-friends screen puts its search here. */
  children?: React.ReactNode;
}) {
  const t = await getT();
  const copy = COPY[kind];

  let page: Page | null = null;
  let error: string | null = null;
  try {
    const scope = owner === undefined ? await ownListScope() : owner;
    if (!scope) throw new Error('Own list unavailable');
    owner = scope;
    page = await fetchOwnListPage(kind, null);
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : t(copy.loadError);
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
        <h1 className="mt-4 text-xl">{t(copy.title)}</h1>
        <p className="mt-4 text-sm text-text-muted">{t(copy.lead)}</p>
      </div>

      {owner ? children : null}

      {error ? (
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-base text-text">{error}</p>
          <Link href={copy.href} className="nx-btn-secondary mt-16">
            {t('common.retry')}
          </Link>
        </div>
      ) : null}

      {page?.rows.length === 0 ? (
        <div className="nx-card p-32 text-center">
          <h2 className="text-lg">{t(copy.empty)}</h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">{t(copy.emptyBody)}</p>
        </div>
      ) : null}

      {page && owner && page.rows.length > 0 ? (
        <OwnListRows
          // Keyed by the first page's ids, so a refresh after an add remounts with the new first page instead of
          // keeping the rows this component already holds.
          key={
            owner.userId + ':' + owner.binding + ':' + page.rows.map((row) => row.userId).join(',')
          }
          owner={owner}
          kind={kind}
          initialRows={page.rows}
          initialNext={page.next}
        />
      ) : null}
    </div>
  );
}
