import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type {
  CommunityBanView,
  CommunityLogEntryView,
  CommunityView,
  JoinRequestView,
  Page,
  PostView,
  ProfileView,
} from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { hydratePeople, personName } from '@/lib/people';
import { Avatar } from '../../../Avatar';
import { JoinRequestActions } from './JoinRequestActions';
import { UnbanButton } from './UnbanButton';
import { PostApprovalActions } from './PostApprovalActions';
import { LogEntryText } from './LogEntryText';
import { brand } from '@nexora/design-tokens';
import { getT } from '@/i18n/server';
import { CommunityModerationScope } from './ModerationScope';
import type { ModerationScope } from '@/lib/community-moderation-receipt';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT();
  return { title: t('communityModeration.title') };
}

/**
 * A community's moderation surface: the join queue, the ban list, and the log.
 *
 * <h2>Three envelopes again, and two of them are bare arrays</h2>
 * The join queue is `Page<JoinRequestView>` with a real cursor and a populated `totalCount`; the ban list and the
 * moderation log are **bare arrays** with a `limit` and no cursor at all. So the queue can be paged and the other
 * two are bounded views that say so, rather than offering a "more" control with nowhere to send it.
 *
 * <h2>The queue is oldest-first</h2>
 * Deliberately, unlike almost every other list in this product. A join queue is work to be done, and the person
 * who has waited longest should be decided first — so this page does not re-sort it and does not present it as a
 * feed.
 *
 * <h2>Why hydration is unavoidable here</h2>
 * `BanView` carries `userId` and `bannedBy` as bare ids with no handle at all, and every log row carries
 * `actorId` and `targetId` the same way. Without `/users/summaries` this screen is a list of UUIDs. Join requests
 * are the exception — they carry `handle` and `displayName` already, though both are null when the account no
 * longer resolves, so that case still needs handling.
 *
 * Ids the viewer may not see are **omitted** from the hydration response rather than tombstoned, so a missing
 * entry means "not available to you" and is rendered as such rather than retried.
 */
/** Log rows per page. A full page is the only "there may be more" signal the bare array gives. */
const LOG_PAGE_SIZE = 25;

export default async function ModerationPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ cursor?: string; before?: string; beforeId?: string }>;
}) {
  const { slug } = await params;
  const { cursor, before, beforeId } = await searchParams;
  const t = await getT();

  let community: CommunityView;
  try {
    community = await api<CommunityView>(`/api/v1/communities/by-slug/${encodeURIComponent(slug)}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  const queueQuery = new URLSearchParams({ limit: '20' });
  if (cursor) {
    queueQuery.set('cursor', cursor);
  }

  /*
   * The log is keyset-paged: the last row's `createdAt` and `id` together, newest first. Both are required —
   * the server reads the first page when either is missing — so they travel as a pair in the URL.
   */
  const logQuery = new URLSearchParams({ limit: String(LOG_PAGE_SIZE) });
  // A hand-edited or truncated URL would 400 on the server; it reads the first page instead.
  const pagingLog =
    !!before &&
    !!beforeId &&
    !Number.isNaN(Date.parse(before)) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(beforeId);
  if (pagingLog && before && beforeId) {
    logQuery.set('before', before);
    logQuery.set('beforeId', beforeId);
  }
  let queue: Page<JoinRequestView> | null = null;
  let bans: CommunityBanView[] | null = null;
  let log: CommunityLogEntryView[] | null = null;
  let pendingPosts: PostView[] | null = null;
  let refused = false;

  try {
    [queue, bans, log, pendingPosts] = await Promise.all([
      api<Page<JoinRequestView>>(`/api/v1/communities/${community.id}/join-requests?${queueQuery}`),
      api<CommunityBanView[]>(`/api/v1/communities/${community.id}/bans?limit=25`),
      api<CommunityLogEntryView[]>(
        `/api/v1/communities/${community.id}/moderation-log?${logQuery}`,
      ),
      // Caught on its own rather than joining the shared catch below. The other three establish whether the
      // caller moderates this community at all; this one failing must not be read as "you are not a moderator"
      // and render the refusal panel over a working page.
      api<PostView[]>(`/api/v1/posts/community/${community.id}/pending?limit=25`).catch(() => null),
    ]);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
      /*
       * A member who is not a moderator gets 403, and a non-member of a private community would have 404'd on the
       * community fetch above. Both render the same refusal here, because from this page's point of view they mean
       * the same thing: these tools are not yours. Note the server deliberately uses 403 rather than 404 for a
       * member — they already know the community exists, so hiding it from them would be incoherent.
       */
      refused = true;
    } else {
      throw error;
    }
  }

  // One hydration pass for every bare id on the page, deduplicated by the helper.
  const people = await hydratePeople([
    ...(bans ?? []).flatMap((ban) => [ban.userId, ban.bannedBy]),
    // A POST target is a post id, not a person, so it is not sent for hydration.
    ...(log ?? []).flatMap((entry) => [
      entry.actorId,
      entry.targetType === 'POST' ? '' : (entry.targetId ?? ''),
    ]),
  ]);

  if (refused) {
    return (
      <section className="space-y-16">
        <Header slug={community.slug} name={community.name} />
        <div className="nx-card p-24 text-center">
          <p className="text-sm font-medium text-text">{t('communityModeration.refusedTitle')}</p>
          <p className="mx-auto mt-8 max-w-prose text-xs text-text-muted">
            {t('communityModeration.refusedBody')}
          </p>
          <Link href={`/c/${community.slug}`} className="nx-btn-secondary mt-16">
            {t('communities.backToCommunity')}
          </Link>
        </div>
      </section>
    );
  }

  const currentActor = await api<ProfileView>('/api/v1/users/me', {
    expectedStatus: 200,
    rejectRedirect: true,
  }).catch(() => null);
  if (
    !currentActor?.userId ||
    (community.viewerRole !== 'OWNER' && community.viewerRole !== 'MODERATOR') ||
    (community.viewerRole === 'OWNER' && community.ownerId !== currentActor.userId) ||
    (community.viewerRole === 'MODERATOR' && community.ownerId === currentActor.userId)
  )
    return (
      <section role="alert" className="nx-card p-16 space-y-8">
        <p>{t('communityModeration.decisionUnconfirmed')}</p>
        <a href={`/c/${community.slug}/moderation`} className="nx-btn-secondary">
          {t('communityModeration.reviewModeration')}
        </a>
      </section>
    );
  const scope: ModerationScope = {
    communityId: community.id,
    slug: community.slug,
    viewerId: currentActor.userId,
    viewerRole: community.viewerRole,
  };
  return (
    <CommunityModerationScope
      key={`${community.id}:${scope.viewerId}:${scope.viewerRole}`}
      scope={scope}
    >
      <section className="space-y-24">
        <Header slug={community.slug} name={community.name} />

        {/* ------------------------------------------------------------- join queue */}

        <section aria-labelledby="queue-heading" className="space-y-8">
          <div className="flex items-center gap-12">
            <h2 id="queue-heading" className="text-base font-semibold text-text">
              {t('communityModeration.queue.title')}
            </h2>
            {/*
            `totalCount` is the count of *pending* requests and is populated on this endpoint, so it is the honest
            number to show beside the heading — unlike `items.length`, which is one page of it.
          */}
            {queue?.totalCount ? (
              <span className="rounded-full bg-accent-subtle px-8 py-2 text-2xs font-semibold text-accent-text">
                {t('communityModeration.waiting', { count: queue.totalCount })}
              </span>
            ) : null}
          </div>

          {!community.approvalRequired ? (
            <p className="text-xs text-text-subtle">
              {t('communityModeration.queue.openCommunity')}
            </p>
          ) : null}

          {queue?.items.length === 0 ? (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              {cursor
                ? t('communityModeration.queue.noMore')
                : t('communityModeration.queue.empty')}
            </p>
          ) : null}

          {queue && queue.items.length > 0 ? (
            <ul className="nx-card divide-y divide-border">
              {queue.items.map((request) => {
                const name =
                  request.displayName ??
                  request.handle ??
                  t('communityModeration.members.accountUnavailable');
                return (
                  <li key={request.id} className="space-y-8 p-12">
                    <div className="flex items-start gap-12">
                      <Avatar displayName={request.handle ? name : '?'} size="md" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-text">
                          {request.handle ? (
                            <Link
                              href={`/u/${request.handle}`}
                              className="nx-focusable rounded-sm hover:underline"
                            >
                              {name}
                            </Link>
                          ) : (
                            // Kept rather than dropped: the request is still real and still needs deciding, even
                            // though the account behind it can no longer be rendered.
                            <span className="text-text-muted">{name}</span>
                          )}
                        </p>
                        <p className="truncate text-xs text-text-muted">
                          {request.handle
                            ? `@${request.handle}`
                            : t('communityModeration.members.accountGone')}
                          <span aria-hidden="true"> · </span>
                          {t('communityModeration.queue.asked')}{' '}
                          <time
                            dateTime={request.createdAt}
                            title={absoluteTime(request.createdAt)}
                          >
                            {relativeTime(request.createdAt)}
                          </time>
                        </p>
                        {request.message ? (
                          <p className="mt-6 whitespace-pre-wrap break-words rounded-md bg-surface-sunken p-8 text-xs text-text">
                            {request.message}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    <JoinRequestActions
                      scope={{
                        ...scope,
                        requestId: request.id,
                        userId: request.userId,
                        createdAt: request.createdAt,
                        cursor,
                      }}
                      applicantName={name}
                      allowApproval={community.quarantined === false}
                    />
                  </li>
                );
              })}
            </ul>
          ) : null}

          {queue?.nextCursor ? (
            <nav
              aria-label={t('communityModeration.members.pagination')}
              className="flex justify-center"
            >
              <Link
                href={`/c/${community.slug}/moderation?cursor=${encodeURIComponent(queue.nextCursor)}`}
                className="nx-btn-secondary"
              >
                {t('communityModeration.queue.older')}
              </Link>
            </nav>
          ) : null}
        </section>

        {/* ------------------------------------------------------------- post approvals */}

        <section aria-labelledby="post-queue-heading" className="space-y-8">
          <div className="flex items-center gap-12">
            <h2 id="post-queue-heading" className="text-base font-semibold text-text">
              {t('communityModeration.posts.title')}
            </h2>
            {pendingPosts && pendingPosts.length > 0 ? (
              <span className="rounded-full bg-accent-subtle px-8 py-2 text-2xs font-semibold text-accent-text">
                {t('communityModeration.waiting', { count: pendingPosts.length })}
              </span>
            ) : null}
          </div>

          {!community.postApprovalRequired ? (
            <p className="text-xs text-text-subtle">
              {t('communityModeration.posts.publishesImmediately')}
            </p>
          ) : null}

          {pendingPosts === null ? (
            <p role="alert" className="nx-card p-16 text-xs text-danger">
              {t('communityModeration.posts.loadError')}
            </p>
          ) : pendingPosts.length === 0 ? (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              {t('communityModeration.posts.empty')}
            </p>
          ) : (
            <ul className="space-y-8">
              {pendingPosts.map((post) => (
                <li key={post.id} className="nx-card space-y-8 p-16">
                  <div className="flex items-baseline gap-8">
                    <p className="text-xs font-semibold text-text">
                      {post.authorHandle ? (
                        <Link
                          href={`/u/${post.authorHandle}`}
                          className="nx-focusable rounded-sm hover:underline"
                        >
                          {post.authorDisplayName ?? `@${post.authorHandle}`}
                        </Link>
                      ) : (
                        t('communityModeration.posts.unknownAuthor')
                      )}
                    </p>
                    <time
                      dateTime={post.createdAt}
                      title={absoluteTime(post.createdAt)}
                      className="ms-auto shrink-0 text-2xs text-text-subtle"
                    >
                      {relativeTime(post.createdAt)}
                    </time>
                  </div>

                  {/*
                  Rendered as plain text rather than through PostCard. A held post has no reactions, no comments
                  and no share affordance — none of that exists until it is published — so a PostCard here would
                  offer controls that act on something not yet visible to anybody. The body is what the decision
                  is about, and `whitespace-pre-wrap` keeps what the author actually typed.
                */}
                  <p className="whitespace-pre-wrap break-words text-sm text-text">
                    {post.body?.length ? (
                      post.body
                    ) : (
                      <span className="italic text-text-muted">
                        {t('communityModeration.posts.noText')}
                      </span>
                    )}
                  </p>

                  {/*
                  Attachments are deliberately not summarised here. This client's `PostView` does not model
                  `media` at all — no surface renders post media yet — so a count would have to come from a field
                  that is not in the type. A moderator approving a post with an image currently sees only its
                  text, which is a real limitation and is recorded in TODO.md rather than papered over with a
                  number this client cannot obtain.
                */}

                  <PostApprovalActions
                    communityId={community.id}
                    slug={community.slug}
                    postId={post.id}
                    authorName={post.authorDisplayName ?? `@${post.authorHandle}`}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* ------------------------------------------------------------- bans */}

        <section aria-labelledby="bans-heading" className="space-y-8">
          <h2 id="bans-heading" className="text-base font-semibold text-text">
            {t('communityModeration.bans.title')}
          </h2>
          <p className="text-xs text-text-subtle">
            {/*
            The inclusion of expired bans is deliberate on the server's part — a repeat pattern is usually the most
            relevant thing about somebody — so it is explained rather than filtered out here.
          */}
            {t('communityModeration.bans.includesExpired')}
          </p>

          {bans?.length === 0 ? (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              {t('communityModeration.bans.empty')}
            </p>
          ) : null}

          {bans && bans.length > 0 ? (
            <ul className="nx-card divide-y divide-border">
              {bans.map((ban) => {
                const subject = people.get(ban.userId);
                const moderator = people.get(ban.bannedBy);
                return (
                  <li key={ban.userId} className="flex items-start gap-12 p-12">
                    <Avatar displayName={personName(subject)} size="md" />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-6 text-sm font-semibold text-text">
                        {subject ? (
                          <Link
                            href={`/u/${subject.handle}`}
                            className="nx-focusable truncate rounded-sm hover:underline"
                          >
                            {personName(subject)}
                          </Link>
                        ) : (
                          <span className="truncate text-text-muted">{personName(subject)}</span>
                        )}
                        {/*
                        `active` is authoritative and is not recomputed from `expiresAt` against the browser's
                        clock — the server evaluates expiry at query time, and a client that disagreed would show a
                        ban as lifted while it was still in force.
                      */}
                        {ban.active ? (
                          <span className="shrink-0 rounded-full bg-danger-subtle px-6 text-2xs font-semibold text-danger">
                            {t('communityModeration.bans.active')}
                          </span>
                        ) : (
                          <span className="shrink-0 rounded-full border border-border px-6 text-2xs text-text-muted">
                            {t('communityModeration.bans.expired')}
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-text-muted">
                        {t('communityModeration.bans.banned')}{' '}
                        <time dateTime={ban.createdAt} title={absoluteTime(ban.createdAt)}>
                          {relativeTime(ban.createdAt)}
                        </time>
                        {moderator ? (
                          <> {t('communityModeration.bans.by', { name: personName(moderator) })}</>
                        ) : null}
                        <span aria-hidden="true"> · </span>
                        {ban.expiresAt ? (
                          <>
                            {t('communityModeration.bans.until')}{' '}
                            <time dateTime={ban.expiresAt} title={absoluteTime(ban.expiresAt)}>
                              {absoluteTime(ban.expiresAt)}
                            </time>
                          </>
                        ) : (
                          t('communityModeration.bans.noEnd')
                        )}
                      </p>
                      {ban.reason ? <p className="mt-4 text-xs text-text">{ban.reason}</p> : null}
                    </div>

                    {ban.active ? (
                      <UnbanButton
                        scope={{
                          ...scope,
                          userId: ban.userId,
                          createdAt: ban.createdAt,
                          expiresAt: ban.expiresAt ?? null,
                          bannedBy: ban.bannedBy ?? null,
                          reason: ban.reason ?? null,
                        }}
                        subjectName={personName(subject)}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        {/* ------------------------------------------------------------- log */}

        <section aria-labelledby="log-heading" className="space-y-8">
          <h2 id="log-heading" className="text-base font-semibold text-text">
            {t('communityModeration.log.title')}
          </h2>

          {log?.length === 0 && !pagingLog ? (
            <p className="nx-card p-24 text-center text-sm text-text-muted">
              {t('communityModeration.log.empty')}
            </p>
          ) : null}

          {log && log.length > 0 ? (
            <ul className="nx-card divide-y divide-border">
              {log.map((entry) => {
                return (
                  <li key={entry.id} className="p-12">
                    <p className="text-xs text-text">
                      <LogEntryText entry={entry} people={people} />
                    </p>
                    <p className="mt-2 text-2xs text-text-subtle">
                      <time dateTime={entry.createdAt} title={absoluteTime(entry.createdAt)}>
                        {relativeTime(entry.createdAt)}
                      </time>
                      {entry.reason ? <> · {entry.reason}</> : null}
                    </p>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {log && log.length >= LOG_PAGE_SIZE && log[log.length - 1] ? (
            <div className="flex flex-wrap justify-center gap-8">
              <Link
                href={`/c/${community.slug}/moderation?${new URLSearchParams({
                  ...(cursor ? { cursor } : {}),
                  before: log[log.length - 1]?.createdAt ?? '',
                  beforeId: log[log.length - 1]?.id ?? '',
                })}#log-heading`}
                className="nx-btn-secondary"
              >
                {t('communityModeration.log.older')}
              </Link>
            </div>
          ) : pagingLog && log ? (
            <p className="text-center text-xs text-text-subtle">
              {t('communityModeration.log.endOfLog')}
            </p>
          ) : null}
          {pagingLog ? (
            <div className="flex justify-center">
              <Link
                href={`/c/${community.slug}/moderation${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}#log-heading`}
                className="nx-btn-ghost px-12 text-xs"
              >
                {t('communityModeration.log.newest')}
              </Link>
            </div>
          ) : null}
          <p className="text-xs text-text-subtle">
            {t('communityModeration.log.footer', { brand: brand.name })}
          </p>
        </section>
      </section>
    </CommunityModerationScope>
  );
}

async function Header({ slug, name }: { slug: string; name: string }) {
  const t = await getT();
  return (
    <div className="flex items-center gap-12">
      <Link
        href={`/c/${slug}`}
        aria-label={t('communities.backToCommunity')}
        className="nx-btn-ghost px-8"
      >
        <span aria-hidden="true">←</span>
      </Link>
      <div className="min-w-0">
        <h1 className="truncate text-xl font-bold text-text">{t('communityModeration.title')}</h1>
        <p className="truncate text-xs text-text-muted">{name}</p>
      </div>
    </div>
  );
}
