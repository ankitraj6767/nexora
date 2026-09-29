import Link from 'next/link';
import { api, ApiError } from '@/lib/api';
import type { CommunityView, Page } from '@/lib/types';
import { getT } from '@/i18n/server';
import { CommunityCard } from '@/app/(app)/communities/CommunityCard';

const PAGE_SIZE = 20;

/**
 * A profile's Communities tab: `GET /communities/joined-by/{userId}`.
 *
 * <h2>Four outcomes, kept apart</h2>
 * A list (possibly empty), a refusal (`403 COMMUNITIES_LIST_PRIVATE`, the owner's setting), a failure worth a retry,
 * and — for a signed-out reader — a prompt to sign in, since the endpoint answers only for an account. The refusal
 * is never drawn as an empty list: "not in any communities" would be a claim about the person that is not true.
 *
 * <h2>What the list can contain is the server's decision</h2>
 * Another person's tab shows public communities, plus restricted ones the reader is also in; private communities
 * never appear on anyone else's profile. The owner sees all of theirs, with a note saying what others see.
 *
 * Paged by the server's signed cursor, carried in `?tab=communities&cursor=`.
 */
export async function ProfileCommunities({
  userId,
  handle,
  isSelf,
  anonymous,
  cursor,
}: {
  userId: string;
  handle: string;
  isSelf: boolean;
  anonymous: boolean;
  cursor?: string;
}) {
  const t = await getT();
  const selfHref = `/u/${handle}?tab=communities`;

  if (anonymous) {
    return (
      <div className="nx-card p-32 text-center">
        <p className="mx-auto max-w-prose text-sm text-text-muted">
          {t('profile.communities.signIn', { handle })}
        </p>
        <Link href="/login" className="nx-btn-primary mt-16">
          {t('profile.communities.signInAction')}
        </Link>
      </div>
    );
  }

  let page: Page<CommunityView> | null = null;
  let withheld = false;
  let error: string | null = null;
  try {
    const query = `limit=${PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    page = await api<Page<CommunityView>>(`/api/v1/communities/joined-by/${userId}?${query}`);
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 403) {
      withheld = true;
    } else {
      error = caught instanceof ApiError ? caught.message : t('profile.communities.loadError');
    }
  }

  if (withheld) {
    // Not an error: the owner configured it, and there is nothing to retry.
    return (
      <div className="nx-card p-32 text-center">
        <h3 className="text-lg">{t('profile.communities.withheldTitle')}</h3>
        <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
          {t('profile.communities.withheld', { handle })}
        </p>
      </div>
    );
  }

  if (error !== null || page === null) {
    return (
      <div role="alert" className="nx-card p-24 text-center">
        <p className="text-base text-text">{error ?? t('profile.communities.loadError')}</p>
        <Link href={selfHref} className="nx-btn-secondary mt-16">
          {t('common.retry')}
        </Link>
      </div>
    );
  }

  if (page.items.length === 0) {
    return (
      <div className="nx-card p-32 text-center">
        <h3 className="text-lg">
          {isSelf ? t('profile.communities.emptySelf') : t('profile.communities.empty')}
        </h3>
        <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
          {isSelf
            ? t('profile.communities.emptySelfBody')
            : t('profile.communities.emptyBody', { handle })}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-12">
      {isSelf ? (
        <p className="text-xs text-text-subtle">
          {t('profile.communities.selfNote')}{' '}
          <Link href="/settings/privacy" className="nx-focusable rounded-sm underline">
            {t('settings.privacy')}
          </Link>
        </p>
      ) : null}
      <ul className="nx-card divide-y divide-border">
        {page.items.map((community) => (
          <li key={community.id}>
            <CommunityCard community={community} />
          </li>
        ))}
      </ul>
      {page.nextCursor ? (
        <div className="flex justify-center py-24">
          <Link
            href={`${selfHref}&cursor=${encodeURIComponent(page.nextCursor)}`}
            className="nx-btn-secondary"
          >
            {t('profile.communities.older')}
          </Link>
        </div>
      ) : cursor ? (
        <p className="py-24 text-center text-sm text-text-muted">{t('common.endOfList')}</p>
      ) : null}
    </div>
  );
}
