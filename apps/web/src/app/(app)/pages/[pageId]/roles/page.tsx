import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatLocale, getT } from '@/i18n/server';
import { api, ApiError } from '@/lib/api';
import { absoluteTime } from '@/lib/format';
import { NOINDEX } from '@/lib/seo';
import type { PageMemberView, ProfileView, SearchResults } from '@/lib/types';
import { Avatar } from '@/app/(app)/Avatar';
import { ManageHeader, ManageRefused, isPageAdmin, loadManagedPage } from '../manage';
import { RoleControls, AddRoleButton } from './RoleControls';

export async function generateMetadata(): Promise<Metadata> {
  // The search query is in the URL, and a crawled URL would publish what somebody typed.
  return { title: (await getT())('pages.roles.title'), robots: NOINDEX };
}

/**
 * Who holds a role on a page, and granting, changing or removing one.
 *
 * <h2>Admin only, and the server names the refusals</h2>
 * `GET/POST /pages/{id}/roles` and `DELETE /pages/{id}/roles/{userId}` all require ADMIN. The server refuses
 * three changes by name — your own role (`SELF`), the owner's (`OWNER`), and demoting or removing the last admin
 * (`LAST_ADMIN`) — so the first two are not offered as controls at all, and the third is reported in words
 * when it happens (whether a demotion leaves an admin depends on the roster at that moment).
 *
 * <h2>Adding somebody is search, then the server decides</h2>
 * Same shape as close friends: a plain GET form over `GET /search/users`, already gated per candidate by
 * searchability and blocks, so it works before any JavaScript loads.
 */
export default async function PageRolesPage({
  params,
  searchParams,
}: {
  params: Promise<{ pageId: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const [{ pageId }, { q }] = await Promise.all([params, searchParams]);
  const [page, t, locale] = await Promise.all([loadManagedPage(pageId), getT(), getFormatLocale()]);
  const query = (q ?? '').trim();

  if (!isPageAdmin(page.viewerRole)) {
    return (
      <div className="space-y-16">
        <ManageHeader page={page} title={t('pages.roles.title')} />
        <ManageRefused page={page} adminOnly />
      </div>
    );
  }

  let roster: PageMemberView[] | null = null;
  let refused = false;
  try {
    roster = await api<PageMemberView[]>(`/api/v1/pages/${page.id}/roles`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      refused = true;
    }
  }
  if (refused) {
    return (
      <div className="space-y-16">
        <ManageHeader page={page} title={t('pages.roles.title')} />
        <ManageRefused page={page} adminOnly />
      </div>
    );
  }

  const me = await api<ProfileView>('/api/v1/users/me').catch(() => null);
  const members = new Set((roster ?? []).map((member) => member.userId));

  let candidates: { userId: string; handle: string; name: string }[] | null = null;
  let searchError = false;
  if (query !== '') {
    try {
      const results = await api<SearchResults>(
        `/api/v1/search/users?q=${encodeURIComponent(query)}&limit=15`,
      );
      candidates = results.results
        .filter((hit) => hit.type === 'USER' && hit.handle && !members.has(hit.id))
        .map((hit) => ({
          userId: hit.id,
          handle: hit.handle ?? '',
          name: hit.title ?? `@${hit.handle}`,
        }));
    } catch {
      searchError = true;
    }
  }

  const roleName = (role: string) =>
    role === 'ADMIN'
      ? t('pages.roles.role.ADMIN')
      : role === 'EDITOR'
        ? t('pages.roles.role.EDITOR')
        : t('pages.roles.role.ANALYST');

  return (
    <div className="space-y-24">
      <ManageHeader page={page} title={t('pages.roles.title')} lead={t('pages.roles.lead')} />

      <section aria-labelledby="roles-heading" className="space-y-8">
        <h2 id="roles-heading" className="text-base font-semibold text-text">
          {t('pages.roles.current')}
        </h2>
        {roster === null ? (
          <div role="alert" className="nx-card p-24 text-center">
            <p className="text-sm text-text">{t('pages.roles.loadError')}</p>
            <Link href={`/pages/${page.id}/roles`} className="nx-btn-secondary mt-12">
              {t('common.retry')}
            </Link>
          </div>
        ) : roster.length === 0 ? (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            {t('pages.roles.empty')}
          </p>
        ) : (
          <ul className="nx-card divide-y divide-border">
            {roster.map((member) => {
              const name =
                member.displayName ??
                (member.handle ? `@${member.handle}` : t('pages.roles.accountUnavailable'));
              const isSelf = me?.userId === member.userId;
              const isOwner = member.userId === page.ownerUserId;
              return (
                <li key={member.userId} className="flex flex-wrap items-center gap-12 p-12">
                  <Avatar displayName={name} size="sm" />
                  <div className="min-w-0 flex-1">
                    {member.handle ? (
                      <Link
                        href={`/u/${member.handle}`}
                        className="nx-focusable block truncate rounded-sm text-sm font-medium text-text hover:underline"
                      >
                        {name}
                      </Link>
                    ) : (
                      <span className="block truncate text-sm font-medium text-text-muted">
                        {name}
                      </span>
                    )}
                    <p className="truncate text-xs text-text-muted">
                      {roleName(member.role)}
                      {isOwner ? <> · {t('pages.roles.ownerBadge')}</> : null}
                      {isSelf ? <> · {t('pages.roles.you')}</> : null}
                      <span aria-hidden="true"> · </span>
                      <time dateTime={member.since}>
                        {t('pages.roles.since', { date: absoluteTime(member.since, locale) })}
                      </time>
                    </p>
                  </div>
                  {isSelf ? (
                    <p className="text-2xs text-text-subtle">{t('pages.roles.cannotChangeSelf')}</p>
                  ) : isOwner ? (
                    <p className="text-2xs text-text-subtle">{t('pages.roles.ownerFixed')}</p>
                  ) : (
                    <RoleControls
                      pageId={page.id}
                      userId={member.userId}
                      name={name}
                      role={member.role}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="add-role-heading" className="nx-card space-y-12 p-16">
        <div>
          <h2 id="add-role-heading" className="text-base font-semibold text-text">
            {t('pages.roles.addTitle')}
          </h2>
          <p className="mt-2 text-xs text-text-muted">{t('pages.roles.addHint')}</p>
        </div>
        <form action={`/pages/${page.id}/roles`} method="get" role="search" className="flex gap-8">
          <label htmlFor="role-query" className="sr-only">
            {t('pages.roles.searchLabel')}
          </label>
          <input
            id="role-query"
            name="q"
            type="search"
            defaultValue={query}
            placeholder={t('pages.roles.searchPlaceholder')}
            autoComplete="off"
            className="nx-input"
          />
          <button type="submit" className="nx-btn-primary shrink-0">
            {t('common.search')}
          </button>
        </form>
        {searchError ? (
          <div role="alert" className="text-center text-sm text-danger">
            <p>{t('pages.roles.searchFailed')}</p>
            <Link
              href={`/pages/${page.id}/roles?q=${encodeURIComponent(query)}`}
              className="nx-btn-secondary mt-8"
            >
              {t('common.retry')}
            </Link>
          </div>
        ) : null}
        {candidates && candidates.length === 0 ? (
          <p className="text-center text-sm text-text-muted">
            {t('pages.roles.noResults', { query })}
          </p>
        ) : null}
        {candidates && candidates.length > 0 ? (
          <ul className="divide-y divide-border">
            {candidates.map((candidate) => (
              <li key={candidate.userId} className="flex flex-wrap items-center gap-12 py-8">
                <Avatar displayName={candidate.name} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text">{candidate.name}</p>
                  <p className="truncate text-xs text-text-muted">@{candidate.handle}</p>
                </div>
                <AddRoleButton pageId={page.id} userId={candidate.userId} name={candidate.name} />
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-labelledby="role-guide-heading" className="space-y-8">
        <h2 id="role-guide-heading" className="text-sm font-semibold text-text">
          {t('pages.roles.guideTitle')}
        </h2>
        <dl className="nx-card divide-y divide-border text-sm">
          {(['ADMIN', 'EDITOR', 'ANALYST'] as const).map((role) => (
            <div key={role} className="p-12">
              <dt className="font-medium text-text">{roleName(role)}</dt>
              <dd className="mt-2 text-xs text-text-muted">
                {role === 'ADMIN'
                  ? t('pages.roles.describe.ADMIN')
                  : role === 'EDITOR'
                    ? t('pages.roles.describe.EDITOR')
                    : t('pages.roles.describe.ANALYST')}
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
