import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { api, ApiError } from '@/lib/api';
import type { ConversationView, ProfileView, SearchResults } from '@/lib/types';
import { absoluteTime, relativeTime } from '@/lib/format';
import { conversationTitle, otherParticipants, participantName } from '@/lib/conversations';
import { Avatar } from '../../../Avatar';
import { GroupRename } from './GroupRename';
import { MemberActions } from './MemberActions';
import { AddMembers } from './AddMembers';
import { ConversationSettings } from './ConversationSettings';

export const metadata: Metadata = {
  title: 'Conversation details',
};

/**
 * Conversation settings, members and group administration.
 *
 * <h2>Why this is a page rather than a dropdown</h2>
 * Almost everything here is consequential and needs room to explain itself. "Remove" is irreversible from
 * the removed person's side and silently drops their access to history; "Leave" on a group you administer
 * hands the group to somebody else; declining to explain either in a 200px menu is how people do things
 * they did not intend.
 *
 * <h2>Admin controls appear only for admins</h2>
 * Not for tidiness — the server refuses these to a non-admin, and every messaging refusal is a `404`
 * rather than a `403`. So a rename button offered to a member would fail with "conversation not found"
 * on a conversation plainly open in front of them, which is the least debuggable error message possible.
 *
 * <h2>The 16-participant cap is surfaced, not hidden</h2>
 * `ConversationView.participants` is truncated to 16 by the server with no total count. A roster that
 * silently shows 16 of 40 members is a lie a moderator might act on, so when the list is at the cap this
 * page says the list may be incomplete rather than implying it is the whole group.
 */

/** The server's own cap on the participant list. Above this, completeness cannot be claimed. */
const PARTICIPANTS_RENDERED = 16;

export default async function ConversationDetailsPage({
  params,
  searchParams,
}: {
  params: Promise<{ conversationId: string }>;
  searchParams: Promise<{ q?: string }>;
}) {
  const { conversationId } = await params;
  const { q } = await searchParams;
  const query = (q ?? '').trim();

  let conversation: ConversationView;
  let me: ProfileView;

  try {
    [conversation, me] = await Promise.all([
      api<ConversationView>(`/api/v1/conversations/${conversationId}`),
      api<ProfileView>('/api/v1/users/me'),
    ]);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  const viewerId = me.userId ?? '';
  const title = conversationTitle(conversation, viewerId);
  const isGroup = conversation.type === 'GROUP';
  const isAdmin = conversation.ownRole === 'ADMIN';
  const others = otherParticipants(conversation, viewerId);

  // Candidates for adding, only fetched when a search was asked for and only meaningful for a group.
  let candidates: SearchResults | null = null;
  if (isGroup && isAdmin && query !== '') {
    candidates = await api<SearchResults>(
      `/api/v1/search/users?q=${encodeURIComponent(query)}&limit=15`,
    ).catch(() => null);
  }

  return (
    <section aria-labelledby="details-heading" className="space-y-24">
      <div className="flex items-center gap-12">
        <Link
          href={`/messages/${conversation.id}`}
          aria-label="Back to the conversation"
          className="nx-btn-ghost px-8"
        >
          <span aria-hidden="true">←</span>
        </Link>
        <div className="min-w-0">
          <h1 id="details-heading" className="truncate text-xl font-bold text-text">
            {title}
          </h1>
          <p className="text-xs text-text-muted">
            {isGroup ? 'Group' : 'Direct conversation'}
            <span aria-hidden="true"> · </span>
            created{' '}
            <time dateTime={conversation.createdAt} title={absoluteTime(conversation.createdAt)}>
              {relativeTime(conversation.createdAt)}
            </time>
          </p>
        </div>
      </div>

      {isGroup && isAdmin ? (
        <GroupRename conversationId={conversation.id} currentTitle={conversation.title ?? ''} />
      ) : null}

      {/* ------------------------------------------------------------- members */}

      <section aria-labelledby="members-heading" className="space-y-8">
        <h2 id="members-heading" className="text-base font-semibold text-text">
          {isGroup ? 'Members' : 'People'}
        </h2>

        <ul className="nx-card divide-y divide-border">
          {conversation.participants.map((participant) => {
            const name = participantName(participant);
            const isSelf = participant.userId === viewerId;

            return (
              <li key={participant.userId} className="flex items-center gap-12 p-12">
                {participant.handle ? (
                  <Link href={`/u/${participant.handle}`} className="nx-focusable rounded-full">
                    <Avatar displayName={name} size="md" />
                  </Link>
                ) : (
                  <Avatar displayName={name} size="md" />
                )}

                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-6 text-sm font-semibold text-text">
                    {participant.handle ? (
                      <Link
                        href={`/u/${participant.handle}`}
                        className="nx-focusable truncate rounded-sm hover:underline"
                      >
                        {name}
                      </Link>
                    ) : (
                      <span className="truncate">{name}</span>
                    )}
                    {isSelf ? (
                      <span className="shrink-0 text-2xs text-text-subtle">(you)</span>
                    ) : null}
                    {/*
                      Admin is only meaningful in a group. A direct conversation has no admin, because
                      there is nothing to administer and one side being able to remove the other would be
                      a harassment vector — so the badge is suppressed rather than rendered as false.
                    */}
                    {isGroup && participant.admin ? (
                      <span className="shrink-0 rounded-full bg-accent-subtle px-6 text-2xs font-semibold text-accent-text">
                        Admin
                      </span>
                    ) : null}
                    {participant.left ? (
                      <span className="shrink-0 text-2xs text-text-subtle">left</span>
                    ) : null}
                  </p>
                  <p className="truncate text-xs text-text-muted">
                    {participant.handle ? `@${participant.handle}` : 'Account unavailable'}
                    <span aria-hidden="true"> · </span>
                    joined{' '}
                    <time
                      dateTime={participant.joinedAt}
                      title={absoluteTime(participant.joinedAt)}
                    >
                      {relativeTime(participant.joinedAt)}
                    </time>
                  </p>
                </div>

                {/*
                  Admin controls, and never on yourself: leaving is the action for that and it lives
                  below, with its own explanation of what happens to the group. Also never on another
                  admin — the server refuses it, so offering it would produce a 404 on a visible row.
                */}
                {isGroup && isAdmin && !isSelf && !participant.admin && !participant.left ? (
                  <MemberActions
                    conversationId={conversation.id}
                    memberId={participant.userId}
                    memberName={name}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>

        {conversation.participants.length >= PARTICIPANTS_RENDERED ? (
          <p className="text-xs text-warning">
            Showing the first {PARTICIPANTS_RENDERED} members. The API does not return a total, so
            this group may have more.
          </p>
        ) : null}

        {isGroup && !isAdmin ? (
          <p className="text-xs text-text-subtle">
            Only group admins can add, remove or promote members.
          </p>
        ) : null}
      </section>

      {/* ------------------------------------------------------------- add members */}

      {isGroup && isAdmin ? (
        <section aria-labelledby="add-heading" className="space-y-8">
          <h2 id="add-heading" className="text-base font-semibold text-text">
            Add people
          </h2>

          <form
            action={`/messages/${conversation.id}/details`}
            method="get"
            role="search"
            className="flex gap-8"
          >
            <label htmlFor="add-query" className="sr-only">
              Search for people to add
            </label>
            <input
              id="add-query"
              name="q"
              type="search"
              defaultValue={query}
              placeholder="Search by name or @handle"
              autoComplete="off"
              className="nx-input"
            />
            <button type="submit" className="nx-btn-secondary shrink-0">
              Search
            </button>
          </form>

          {query !== '' && candidates ? (
            <AddMembers
              conversationId={conversation.id}
              candidates={candidates.results
                .filter(
                  (hit) =>
                    hit.type === 'USER' &&
                    // Already in the group. Offering them would produce a confusing partial success:
                    // the server counts an existing member as omitted rather than failing the call.
                    !conversation.participants.some((participant) => participant.userId === hit.id),
                )
                .map((hit) => ({
                  userId: hit.id,
                  handle: hit.handle ?? '',
                  displayName: hit.title,
                }))}
            />
          ) : null}

          {query !== '' && !candidates ? (
            <p role="alert" className="text-xs text-danger">
              We could not search for people just now.
            </p>
          ) : null}
        </section>
      ) : null}

      {/* ------------------------------------------------------------- settings */}

      <ConversationSettings
        conversationId={conversation.id}
        muted={conversation.muted}
        mutedUntil={conversation.mutedUntil}
        notificationLevel={conversation.notificationLevel}
        isGroup={isGroup}
        isAdmin={isAdmin}
        otherCount={others.length}
      />
    </section>
  );
}
