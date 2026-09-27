import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type {
  CommunityAnnouncementView,
  CommunityRuleView,
  CommunityView,
  MetaConfig,
  Page,
  PostView,
  CommunityMemberView,
  EventView,
} from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { brand } from '@nexora/design-tokens';
import { getViewer } from '@/lib/viewer';
import { NOINDEX, absoluteUrl, describe, publicMetadata } from '@/lib/seo';
import { getT } from '@/i18n/server';
import { JsonLd } from '@/app/JsonLd';
import {
  canModerate,
  canAdminister,
  memberCountLabel,
  roleLabel,
  viewerStanding,
  visibilityExplanation,
  visibilityLabel,
} from '@/lib/communities';
import { Avatar } from '@/app/(app)/Avatar';
import { PostCard } from '@/app/(app)/PostCard';
import { MembershipButton } from './MembershipButton';
import { CommunityComposer } from './CommunityComposer';
import { AnnouncementComposer } from './AnnouncementComposer';
import { AnnouncementActions } from './AnnouncementActions';
import { EventCard } from '@/app/(app)/events/EventCard';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  /*
   * An anonymous read — the gate applied deliberately, as the old note here asked for once this route moved out
   * of the authenticated shell. A PRIVATE community 404s to a stranger and gets a neutral, noindex title; a
   * RESTRICTED one answers but is still not described, because "members only" is not "public". Only a PUBLIC,
   * non-quarantined community is indexable: a community under moderation review has been removed from discovery,
   * and a search engine is discovery.
   */
  const community = await api<CommunityView>(
    `/api/v1/communities/by-slug/${encodeURIComponent(slug)}`,
    { anonymous: true },
  ).catch(() => null);
  if (!community || community.visibility !== 'PUBLIC') {
    return { title: `@${slug}`, robots: NOINDEX };
  }
  return publicMetadata({
    title: `${community.name} on ${brand.name}`,
    description: describe(community.description) ?? `${community.name} · @${community.slug}`,
    path: `/c/${community.slug}`,
    indexable: !community.quarantined,
  });
}

/**
 * One community.
 *
 * <h2>The visibility rule, and why this page never probes for it</h2>
 * Three levels, three different behaviours, and the client's job is to render what it was given rather than to
 * discover the rule by trial:
 *
 *   - `PRIVATE` and the viewer is not a member → the API answers **404**, with the same error code as a slug that
 *     was never registered. This page calls `notFound()`. A 403 here would confirm the community exists, and for
 *     a private support group that confirmation *is* the harm.
 *   - `RESTRICTED` and the viewer is not a member → the community, its description and its **rules** come back
 *     200, while the roster and announcements would answer 403. The rules are readable on purpose: they are the
 *     terms of joining, and putting them behind membership would mean every member accepted terms they could not
 *     read.
 *   - `PUBLIC` → everything readable, signed out included.
 *
 * `CommunityView.canRead` is the field that decides whether the contents are fetched at all. Using it rather than
 * issuing the request and interpreting a 403 matters for two reasons: it avoids a guaranteed-failing request on
 * every restricted community, and it keeps the authorization decision on the server where `adr/0007` puts it.
 * This page contains no logic that infers access from `visibility` directly.
 */
export default async function CommunityPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [viewer, t] = await Promise.all([getViewer(), getT()]);
  const anonymous = viewer.kind !== 'signed-in';

  let community: CommunityView;
  try {
    community = await api<CommunityView>(
      `/api/v1/communities/by-slug/${encodeURIComponent(slug)}`,
      {
        anonymous,
      },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      // Absent, closed, or private to this viewer. Deliberately indistinguishable.
      notFound();
    }
    throw error;
  }
  // A stranger sees public communities only. RESTRICTED shows its shell to signed-in non-members (that is
  // how they decide to ask to join), but brief §83 is explicit that nothing non-public is server-rendered
  // for an anonymous reader, so for them it is simply not found.
  if (anonymous && community.visibility !== 'PUBLIC') {
    notFound();
  }

  /*
   * Rules are fetched unconditionally; contents only when `canRead`.
   *
   * The two `catch`es differ on purpose. Rules failing is a degraded page — show the community without them.
   * Announcements and the roster are only requested when the server has already said they will succeed, so a
   * failure there is genuinely unexpected and still must not take the page down.
   */
  const [rules, announcements, roster, posts, meta, events] = await Promise.all([
    api<CommunityRuleView[]>(`/api/v1/communities/${community.id}/rules`, { anonymous }).catch(
      () => null,
    ),
    community.canRead
      ? api<CommunityAnnouncementView[]>(
          `/api/v1/communities/${community.id}/announcements?limit=20`,
          { anonymous },
        ).catch(() => null)
      : Promise.resolve(null),
    // The roster preview is for signed-in readers: it names people, and a list of names is not something to
    // hand to a crawler even for a public community.
    community.canRead && !anonymous
      ? api<Page<CommunityMemberView>>(`/api/v1/communities/${community.id}/members?limit=8`).catch(
          () => null,
        )
      : Promise.resolve(null),
    // The community's posts. Gated on `canRead` like the other contents rather than requested and allowed to
    // 403, so a restricted community does not issue a guaranteed-failing request on every render.
    community.canRead
      ? api<PostView[]>(`/api/v1/posts/community/${community.id}?limit=20`, { anonymous })
          .then((items) => (anonymous ? items.filter((post) => post.audience === 'PUBLIC') : items))
          .catch(() => null)
      : Promise.resolve(null),
    // The composer needs the server's real body limit, so its counter and `maxLength` agree with what the
    // server will actually accept rather than with a number copied into the client.
    api<MetaConfig>('/api/v1/meta/config', { anonymous: true }).catch(() => null),
    // Upcoming events scoped to this community. Same `canRead` gate the server applies.
    community.canRead
      ? api<EventView[]>(`/api/v1/communities/${community.id}/events`, { anonymous })
          .then((items) =>
            anonymous ? items.filter((event) => event.visibility === 'PUBLIC') : items,
          )
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const standing = viewerStanding(community);
  const role = roleLabel(community.viewerRole);
  const moderator = canModerate(community);
  const owner = canAdminister(community);

  const structured =
    anonymous && community.visibility === 'PUBLIC' && !community.quarantined
      ? {
          '@context': 'https://schema.org',
          '@type': 'Organization',
          name: community.name,
          url: absoluteUrl(`/c/${community.slug}`),
          ...(community.description ? { description: community.description } : {}),
          ...(community.createdAt ? { foundingDate: community.createdAt } : {}),
        }
      : null;

  return (
    <div className="space-y-24">
      {structured ? <JsonLd data={structured} /> : null}
      {/* ------------------------------------------------------------- header */}

      <header className="nx-card p-16 sm:p-24">
        <div className="flex flex-wrap items-start gap-16">
          <Avatar displayName={community.name} size="lg" />

          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold text-text">{community.name}</h1>
            <p className="mt-2 text-xs text-text-muted">
              @{community.slug}
              <span aria-hidden="true"> · </span>
              {memberCountLabel(community.memberCount)}
              {community.category ? (
                <>
                  <span aria-hidden="true"> · </span>
                  {community.category}
                </>
              ) : null}
              <span aria-hidden="true"> · </span>
              created{' '}
              <time dateTime={community.createdAt} title={absoluteTime(community.createdAt)}>
                {relativeTime(community.createdAt)}
              </time>
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-6">
              <span
                title={visibilityExplanation(community.visibility)}
                className="rounded-full border border-border px-8 py-2 text-2xs font-medium text-text-muted"
              >
                {visibilityLabel(community.visibility)}
              </span>
              {role ? (
                <span className="rounded-full bg-accent-subtle px-8 py-2 text-2xs font-semibold text-accent-text">
                  You are a {role.toLowerCase()}
                </span>
              ) : null}
            </div>
          </div>

          {anonymous ? (
            <Link href="/login" className="nx-btn-primary">
              {t('public.signInToJoin')}
            </Link>
          ) : (
            <MembershipButton community={community} />
          )}
        </div>

        {community.description ? (
          <p className="mt-16 whitespace-pre-wrap break-words border-t border-border pt-16 text-sm text-text">
            {community.description}
          </p>
        ) : null}

        {/*
          The visibility sentence, stated in full rather than only as a tooltip. Somebody deciding whether to join
          is the person who most needs it, and a `title` attribute is invisible on touch.
        */}
        <p className="mt-12 text-xs text-text-subtle">
          {visibilityExplanation(community.visibility)}
        </p>

        {moderator || owner ? (
          <nav
            aria-label="Community management"
            className="mt-16 flex flex-wrap gap-8 border-t border-border pt-16"
          >
            <Link href={`/c/${community.slug}/members`} className="nx-btn-ghost px-12 text-xs">
              Members
            </Link>
            <Link href={`/c/${community.slug}/moderation`} className="nx-btn-ghost px-12 text-xs">
              Moderation
            </Link>
            {owner ? (
              <Link href={`/c/${community.slug}/manage`} className="nx-btn-ghost px-12 text-xs">
                Settings
              </Link>
            ) : null}
          </nav>
        ) : null}
      </header>

      {community.quarantined ? (
        <div className="nx-card border-warning bg-warning-subtle p-16">
          <h2 className="text-sm font-semibold text-text">This community is under review</h2>
          <p className="mt-4 text-xs text-text-muted">
            {/*
              Honest about all three effects, because the member who reads this is often the person who reported
              it and is entitled to know what has and has not happened.
            */}
            Our moderation team is reviewing it. Members can still read and post announcements, but
            it has been removed from discovery and nobody new can join or be invited while the
            review is open.
          </p>
        </div>
      ) : null}

      {community.viewerBanned ? (
        <div className="nx-card border-danger p-16">
          <h2 className="text-sm font-semibold text-text">You are banned from this community</h2>
          <p className="mt-4 text-xs text-text-muted">
            You can still read what is public here, and you cannot join or be invited. Community
            bans are set by that community&rsquo;s moderators, not by Nexora.
          </p>
        </div>
      ) : null}

      {/* ------------------------------------------------------------- contents */}

      {community.canRead ? (
        <>
          {/* ------------------------------------------------------------- posts */}

          <section aria-labelledby="posts-heading" className="space-y-8">
            <h2 id="posts-heading" className="text-base font-semibold text-text">
              Posts
            </h2>

            {/*
              The composer is offered to members only. The server refuses a non-member with a 403 and a banned
              account likewise, so offering it more widely would produce a control that fails on submit — worse
              than its absence, because the user has written something by then.
            */}
            {standing === 'member' ? (
              <CommunityComposer
                communityId={community.id}
                slug={community.slug}
                reviewsPosts={community.postApprovalRequired}
                bodyMaxChars={meta?.postBodyMaxChars ?? 5000}
              />
            ) : (
              <p className="text-xs text-text-subtle">
                {anonymous
                  ? t('public.signInToJoin')
                  : standing === 'banned'
                    ? 'You cannot post in this community.'
                    : 'Join this community to post in it.'}
              </p>
            )}

            {posts === null ? (
              <p role="alert" className="nx-card p-16 text-xs text-danger">
                We could not load posts just now.
              </p>
            ) : posts.length === 0 ? (
              <p className="nx-card p-24 text-center text-sm text-text-muted">
                No posts yet.{standing === 'member' ? ' Be the first.' : ''}
              </p>
            ) : (
              <ul className="space-y-16">
                {posts.map((post) => (
                  <li key={post.id}>
                    {/*
                      The ordinary PostCard, reused rather than reimplemented. A community post *is* a post: it
                      reacts, it has comments, it can be reported — and a bespoke card would mean re-deriving
                      every one of those and getting one subtly wrong.
                    */}
                    <PostCard post={post} interactive={!anonymous} />
                  </li>
                ))}
              </ul>
            )}

            {posts && posts.length >= 20 ? (
              <p className="text-center text-xs text-text-subtle">
                Showing the most recent 20. Paging through a community&rsquo;s posts is not built
                yet.
              </p>
            ) : null}
          </section>

          {/* ------------------------------------------------------------- events */}

          <section aria-labelledby="events-heading" className="space-y-8">
            <div className="flex items-center gap-12">
              <h2 id="events-heading" className="text-base font-semibold text-text">
                Upcoming events
              </h2>
              {/* Members only: the server refuses a community event from a non-member or a banned account. */}
              {standing === 'member' ? (
                <Link
                  href={`/events/new?community=${community.id}`}
                  className="nx-btn-ghost ms-auto px-12 text-xs"
                >
                  Create an event
                </Link>
              ) : null}
            </div>

            {events === null ? (
              <p role="alert" className="nx-card p-16 text-xs text-danger">
                We could not load events just now.
              </p>
            ) : events.length === 0 ? (
              <p className="nx-card p-24 text-center text-sm text-text-muted">
                No upcoming events.
              </p>
            ) : (
              <ul className="space-y-8">
                {events.map((event) => (
                  <li key={event.id}>
                    <EventCard event={event} />
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="announcements-heading" className="space-y-8">
            <div className="flex items-center gap-12">
              <h2 id="announcements-heading" className="text-base font-semibold text-text">
                Announcements
              </h2>
            </div>

            {/*
              Announcements are no longer the community's only content surface — posts exist now — so this says
              what distinguishes them rather than apologising for the absence of posting.
            */}
            <p className="text-xs text-text-subtle">
              Written by moderators, and kept apart from posts so the important things stay
              findable.
            </p>

            {moderator ? (
              <AnnouncementComposer communityId={community.id} slug={community.slug} />
            ) : null}

            {announcements === null ? (
              <p role="alert" className="nx-card p-16 text-xs text-danger">
                We could not load announcements just now.
              </p>
            ) : announcements.length === 0 ? (
              <p className="nx-card p-24 text-center text-sm text-text-muted">
                No announcements yet.
              </p>
            ) : (
              <ul className="space-y-8">
                {announcements.map((announcement) => (
                  <li key={announcement.id} className="nx-card p-16">
                    <div className="flex items-baseline gap-8">
                      <p className="text-xs font-semibold text-text">
                        {announcement.createdByHandle ? (
                          <Link
                            href={`/u/${announcement.createdByHandle}`}
                            className="nx-focusable rounded-sm hover:underline"
                          >
                            @{announcement.createdByHandle}
                          </Link>
                        ) : (
                          'A moderator'
                        )}
                      </p>
                      <time
                        dateTime={announcement.createdAt}
                        title={absoluteTime(announcement.createdAt)}
                        className="ms-auto shrink-0 text-2xs text-text-subtle"
                      >
                        {relativeTime(announcement.createdAt)}
                      </time>
                    </div>

                    {/*
                      Rendered as text, never markup — it is moderator-supplied input and the server does not
                      sanitise it into HTML. `whitespace-pre-wrap` keeps the line breaks they typed.
                    */}
                    <p className="mt-8 whitespace-pre-wrap break-words text-sm text-text">
                      {announcement.body}
                    </p>

                    {/*
                      `pinnedUntil` is a prominence hint, not a filter — the server does not remove expired pins
                      from this list, so it is labelled rather than acted on. Treating it as a filter would hide
                      announcements the server intended to return.
                    */}
                    {announcement.pinnedUntil ? (
                      <p className="mt-6 text-2xs text-text-subtle">
                        Pinned until{' '}
                        <time dateTime={announcement.pinnedUntil}>
                          {absoluteTime(announcement.pinnedUntil)}
                        </time>
                      </p>
                    ) : null}

                    {moderator ? (
                      <AnnouncementActions
                        communityId={community.id}
                        slug={community.slug}
                        announcementId={announcement.id}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* ------------------------------------------------------------- members preview */}

          {roster && roster.items.length > 0 ? (
            <section aria-labelledby="members-heading" className="space-y-8">
              <div className="flex items-center gap-12">
                <h2 id="members-heading" className="text-base font-semibold text-text">
                  Members
                </h2>
                <Link
                  href={`/c/${community.slug}/members`}
                  className="nx-btn-ghost ms-auto px-12 text-xs"
                >
                  See all
                </Link>
              </div>
              <ul className="nx-card divide-y divide-border">
                {roster.items.map((member) => (
                  <li key={member.userId} className="flex items-center gap-12 p-12">
                    <Avatar displayName={member.displayName ?? member.handle ?? '?'} size="sm" />
                    <div className="min-w-0 flex-1">
                      {member.handle ? (
                        <Link
                          href={`/u/${member.handle}`}
                          className="nx-focusable block truncate rounded-sm text-sm font-medium text-text hover:underline"
                        >
                          {member.displayName ?? `@${member.handle}`}
                        </Link>
                      ) : (
                        <span className="block truncate text-sm font-medium text-text-muted">
                          Account unavailable
                        </span>
                      )}
                      <p className="truncate text-xs text-text-muted">
                        {member.handle ? `@${member.handle}` : null}
                        {member.role !== 'MEMBER' ? (
                          <>
                            {member.handle ? <span aria-hidden="true"> · </span> : null}
                            {roleLabel(member.role)}
                          </>
                        ) : null}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : (
        /*
         * The restricted case. Reached only for a `RESTRICTED` community the viewer is not in, or a quarantined
         * `PUBLIC` one — `PRIVATE` never gets here because the fetch above already 404'd.
         *
         * This is an explanation rather than an error, because nothing has gone wrong: the community is
         * deliberately showing its shell. Saying which parts are hidden is what makes the join button make sense.
         */
        <section aria-labelledby="restricted-heading" className="nx-card p-24 text-center">
          <h2 id="restricted-heading" className="text-base font-semibold text-text">
            Members only
          </h2>
          <p className="mx-auto mt-8 max-w-prose text-sm text-text-muted">
            {community.quarantined
              ? 'This community is under review, so its members and announcements are visible only to people already in it.'
              : 'This community shows its name, description and rules to everybody, and keeps its members and announcements for members. Join to see inside.'}
          </p>
        </section>
      )}

      {/* ------------------------------------------------------------- rules */}

      <section aria-labelledby="rules-heading" className="space-y-8">
        <h2 id="rules-heading" className="text-base font-semibold text-text">
          Rules
        </h2>

        {rules === null ? (
          <p role="alert" className="nx-card p-16 text-xs text-danger">
            We could not load the rules just now.
          </p>
        ) : rules.length === 0 ? (
          <p className="nx-card p-24 text-center text-sm text-text-muted">
            This community has not set any rules.
          </p>
        ) : (
          /*
           * `sortOrder` is rendered, never the array index.
           *
           * Removing a rule does not renumber the others, deliberately: past moderation decisions cite rules by
           * position, so renumbering would make a decision that said "removed under rule 3" point at a different
           * rule. Gaps in the numbering are therefore expected and correct, and an <ol> with its own counter would
           * quietly contradict the server. Hence a <ul> with explicit numbers.
           */
          <ul className="nx-card divide-y divide-border">
            {rules.map((rule) => (
              <li key={rule.id} className="flex gap-12 p-16">
                <span
                  aria-hidden="true"
                  className="shrink-0 text-sm font-semibold tabular-nums text-text-subtle"
                >
                  {rule.sortOrder}.
                </span>
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold text-text">
                    <span className="sr-only">Rule {rule.sortOrder}: </span>
                    {rule.title}
                  </h3>
                  {rule.description ? (
                    <p className="mt-4 whitespace-pre-wrap break-words text-xs text-text-muted">
                      {rule.description}
                    </p>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {standing === 'joinable' && community.approvalRequired ? (
        <p className="text-xs text-text-subtle">
          {/*
            Said before the click rather than after, because somebody who expects "Ask to join" to grant access
            immediately will read the resulting silence as a bug.

            Scoped carefully to what is certainly true. A *denial* is deliberately silent — the server publishes no
            event for it, on the reasoning that a denial notification turns a quiet "no" into a prompt to try again
            from another account. An approval does publish `MemberJoined`, and whether that becomes a notification
            is the `notifications` module's decision, not something this page can assert. So this promises nothing
            about approval and is explicit only about the case that is guaranteed.
          */}
          A moderator reviews requests to join this community. If they decide not to let you in, you
          won&rsquo;t be notified — so it is worth checking back.
        </p>
      ) : null}
    </div>
  );
}
