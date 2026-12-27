import type { Metadata } from 'next';
import Link from 'next/link';
import { getFormatLocale, getT } from '@/i18n/server';
import { api, ApiError } from '@/lib/api';
import { absoluteTime } from '@/lib/format';
import { NOINDEX } from '@/lib/seo';
import type { PageMemberView, SearchResults } from '@/lib/types';
import { Avatar } from '@/app/(app)/Avatar';
import { ManageHeader, ManageRefused, isPageAdmin, loadManagedPage } from '../manage';
import { RoleControls, AddRoleButton } from './RoleControls';
import { TransferPageOwnership } from './TransferPageOwnership';
import { PageRoleControlsScope } from './PageRoleControlsScope';
import { getViewer } from '@/lib/viewer';
import { currentRoleSearch, pageRoleScope, visiblePageRoster } from '@/lib/page-role-receipt';

export async function generateMetadata(): Promise<Metadata> {
  // The search query is in the URL, and a crawled URL would publish what somebody typed.
  return { title: (await getT())('pages.roles.title'), robots: NOINDEX };
}

/**
 * Who holds a role on a page, and granting, changing or removing one.
 *
 * <h2>Admin only, and the server names the refusals</h2>
 * Role mutations require ADMIN; the native roster may be read by other role holders, but this management screen is admin only. The server refuses
 * several changes by name — your own assignment (`SELF`), the owner's (`OWNER`), and demoting or removing the last admin
 * (`LAST_ADMIN`) — so the first two are not offered as controls at all, and the third is reported in words
 * when it happens (whether a demotion leaves an admin depends on the roster at that moment).
 *
 * <h2>Adding somebody is search, then the server decides</h2>
 * Same shape as close friends: a plain GET form over `GET /search/users`, already gated per candidate by
 * searchability and blocks, and scope its controls to the current authenticated actor.
 */
export default async function PageRolesPage({
  params,
  searchParams,
}: {
  params: Promise<{ pageId: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const [{ pageId }, { q }] = await Promise.all([params, searchParams]);
  const [page, t, locale, viewer] = await Promise.all([
    loadManagedPage(pageId),
    getT(),
    getFormatLocale(),
    getViewer().catch(() => null),
  ]);
  const query = typeof q === 'string' ? q.trim().slice(0, 200) : '';
  const me = viewer?.kind === 'signed-in' ? viewer.me : null;
  const scope = pageRoleScope(page, pageId, me?.userId);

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
  if (scope) {
    try {
      roster = visiblePageRoster(
        await api<PageMemberView[]>(`/api/v1/pages/${page.id}/roles`, {
          expectedStatus: 200,
          rejectRedirect: true,
          noRetry: true,
        }),
        scope,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) refused = true;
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
  if (!scope || !roster) {
    return (
      <div className="space-y-16">
        <ManageHeader page={page} title={t('pages.roles.title')} />
        <div role="alert" className="nx-card p-24 text-center">
          <p className="text-sm text-text">{t('pages.roles.loadError')}</p>
          <a href={`/pages/${page.id}/roles`} className="nx-btn-secondary mt-12">
            {t('common.retry')}
          </a>
        </div>
      </div>
    );
  }
  let candidates: { userId: string; handle: string; name: string }[] | null = null;
  let searchError = false;
  if (query !== '') {
    try {
      candidates = currentRoleSearch(
        await api<SearchResults>(`/api/v1/search/users?q=${encodeURIComponent(query)}&limit=15`, {
          expectedStatus: 200,
          rejectRedirect: true,
          noRetry: true,
        }),
        scope,
        roster,
      );
      searchError = candidates === null;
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

      <PageRoleControlsScope scope={scope} key={JSON.stringify(scope)}>
        <section aria-labelledby="roles-heading" className="space-y-8">
          <h2 id="roles-heading" className="text-base font-semibold text-text">
            {t('pages.roles.current')}
          </h2>
          <ul className="nx-card divide-y divide-border">
            {roster.map((member) => {
              const name =
                member.displayName ??
                (member.handle ? `@${member.handle}` : t('pages.roles.accountUnavailable'));
              const isSelf = scope.viewerId === member.userId;
              const isOwner = member.userId === scope.ownerId;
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
                    <div className="flex w-full min-w-0 flex-col items-end gap-8 sm:w-auto">
                      <RoleControls
                        key={JSON.stringify([member.userId, member.role, member.since])}
                        scope={scope}
                        target={{
                          kind: 'member',
                          userId: member.userId,
                          role: member.role,
                          since: member.since,
                        }}
                        name={name}
                        role={member.role}
                      />
                      {scope.viewerId === scope.ownerId &&
                      member.role === 'ADMIN' &&
                      member.handle ? (
                        <TransferPageOwnership
                          key={JSON.stringify([
                            member.userId,
                            member.role,
                            member.since,
                            member.handle,
                          ])}
                          scope={scope}
                          target={{
                            kind: 'member',
                            userId: member.userId,
                            role: 'ADMIN',
                            since: member.since,
                            handle: member.handle,
                          }}
                          name={name}
                        />
                      ) : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        <section aria-labelledby="add-role-heading" className="nx-card space-y-12 p-16">
          <div>
            <h2 id="add-role-heading" className="text-base font-semibold text-text">
              {t('pages.roles.addTitle')}
            </h2>
            <p className="mt-2 text-xs text-text-muted">{t('pages.roles.addHint')}</p>
          </div>
          <form
            action={`/pages/${page.id}/roles`}
            method="get"
            role="search"
            className="flex gap-8"
          >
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
          {candidates?.length === 0 ? (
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
                  <AddRoleButton
                    key={JSON.stringify([candidate.userId, candidate.handle, query])}
                    scope={scope}
                    target={{
                      kind: 'search',
                      userId: candidate.userId,
                      handle: candidate.handle,
                      query,
                    }}
                    name={candidate.name}
                  />
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      </PageRoleControlsScope>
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
