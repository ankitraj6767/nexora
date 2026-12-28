'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type {
  FeedResponse,
  FriendView,
  GraphMemberView,
  PostView,
  ProfileView,
  ReactionState,
} from '@/lib/types';
import { hydratePeople, personName } from '@/lib/people';
import { observePostFanout } from '@/lib/post-fanout';

/**
 * Feed and post mutations.
 *
 * Each returns a result object rather than throwing, for the same reason the auth actions do: an
 * uncaught throw in a Server Action renders Next's error boundary, turning a rate-limit message
 * into a full-page crash.
 */

export interface ActionResult {
  ok: boolean;
  error?: string;
  code?: string;
  publishedPostId?: string;
  publishedFeedPending?: true;
}

export async function createPost(_previous: ActionResult, data: FormData): Promise<ActionResult> {
  const rawBody = data.get('body');
  const body = typeof rawBody === 'string' ? rawBody.trim() : '';
  const audience = data.get('audience');
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const mediaAssetIds = data
    .getAll('mediaAssetIds')
    .filter((value): value is string => typeof value === 'string' && UUID.test(value))
    .slice(0, 10);

  /*
   * A poll: two or more non-blank options, each capped at the server's 120, a question capped at 300, and a
   * duration inside the server's 5-minute-to-7-day window. The server re-validates all of it (and the option
   * maximum, which is configuration), so this is a courtesy that turns an obvious mistake into a message
   * before a round trip, not the rule.
   */
  const pollOptions = data
    .getAll('pollOption')
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim().slice(0, 120))
    .filter((value) => value !== '');
  const hasPoll = data.get('pollEnabled') === 'on';
  if (hasPoll && pollOptions.length < 2) {
    return { ok: false, error: 'A poll needs at least 2 options.', code: 'POLL_TOO_FEW' };
  }
  if (hasPoll && mediaAssetIds.length > 0) {
    return {
      ok: false,
      error: 'A poll and a photo are two different posts. Remove the photos or the poll.',
      code: 'POLL_WITH_MEDIA',
    };
  }
  const pollQuestion = data.get('pollQuestion');
  const pollDuration = Number(data.get('pollDuration'));
  const poll = hasPoll
    ? {
        options: pollOptions,
        ...(typeof pollQuestion === 'string' && pollQuestion.trim() !== ''
          ? { question: pollQuestion.trim().slice(0, 300) }
          : {}),
        durationSeconds:
          Number.isFinite(pollDuration) && pollDuration >= 300 && pollDuration <= 604800
            ? Math.round(pollDuration)
            : 86400,
        multipleChoice: data.get('pollMultiple') === 'on',
      }
    : undefined;

  // A custom audience: the people the author picked. Only read when the audience is CUSTOM, deduplicated,
  // and capped at the server's own 500 so a malformed form cannot send an unbounded list.
  const customAudienceUserIds =
    audience === 'CUSTOM'
      ? [
          ...new Set(
            data
              .getAll('customAudienceUserIds')
              .filter((value): value is string => typeof value === 'string' && UUID.test(value)),
          ),
        ].slice(0, 500)
      : [];

  if (body === '' && mediaAssetIds.length === 0 && !poll) {
    return { ok: false, error: 'Write something or add a photo first.' };
  }

  /*
   * Where and how: `CreatePostRequest.location` (a name, a coordinate pair, or both — the server rounds
   * coordinates to about 110 m) and `feeling`, a key from `GET /meta/feelings` that the server validates.
   * Coordinates travel only as a pair and only when both are finite and in range.
   */
  const rawPlace = data.get('locationName');
  const locationName = typeof rawPlace === 'string' ? rawPlace.trim() : '';
  const rawLat = data.get('locationLat');
  const rawLon = data.get('locationLon');
  const lat = Number(rawLat);
  const lon = Number(rawLon);
  const hasCoordinates =
    typeof rawLat === 'string' &&
    rawLat !== '' &&
    typeof rawLon === 'string' &&
    rawLon !== '' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lon) <= 180;
  const location =
    locationName !== '' || hasCoordinates
      ? {
          ...(locationName !== '' ? { name: Array.from(locationName).slice(0, 160).join('') } : {}),
          ...(hasCoordinates ? { lat, lon } : {}),
        }
      : undefined;
  const rawFeeling = data.get('feeling');
  const feeling =
    typeof rawFeeling === 'string' && /^[A-Z_]{1,40}$/.test(rawFeeling) ? rawFeeling : undefined;

  /*
   * Publish later. The browser converts the author's local date and time to an instant (it knows their zone; this
   * server does not), so only a valid ISO instant is forwarded. Whether this account may schedule at all, and the
   * five-minute-to-90-day window, are the server's to decide — its refusal is returned verbatim.
   */
  const rawSchedule = data.get('scheduledFor');
  const scheduledAt =
    typeof rawSchedule === 'string' && rawSchedule !== '' ? new Date(rawSchedule) : null;
  if (scheduledAt && Number.isNaN(scheduledAt.getTime())) {
    return { ok: false, error: 'Choose when to publish.', code: 'SCHEDULE_INVALID' };
  }
  if (scheduledAt && poll) {
    return {
      ok: false,
      error: 'A poll can’t be scheduled — it would open part-way through its voting time.',
      code: 'NOT_SCHEDULABLE',
    };
  }

  // Descriptions are set on the assets before the post exists, so the first reader already has them. A
  // failure here does not block the post — the photo is still worth publishing — but it is reported.
  let altFailed = false;
  for (const id of mediaAssetIds) {
    const alt = data.get(`alt:${id}`);
    if (typeof alt === 'string' && alt.trim() !== '') {
      try {
        await api<unknown>(`/api/v1/media/${id}/alt-text`, {
          method: 'PATCH',
          body: { altText: alt.trim().slice(0, 1000) },
        });
      } catch {
        altFailed = true;
      }
    }
  }

  let created: PostView;
  try {
    created = await api<PostView>('/api/v1/posts', {
      method: 'POST',
      body: {
        ...(body !== '' ? { body } : {}),
        audience: typeof audience === 'string' && audience !== '' ? audience : 'FOLLOWERS',
        ...(mediaAssetIds.length > 0 ? { mediaAssetIds } : {}),
        ...(poll ? { poll } : {}),
        ...(audience === 'CUSTOM' ? { customAudienceUserIds } : {}),
        ...(location ? { location } : {}),
        ...(feeling ? { feeling } : {}),
        ...(scheduledAt ? { scheduledFor: scheduledAt.toISOString() } : {}),
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      if (scheduledAt && error.status === 403) {
        // Scheduling is a creator-account permission, and there is no way to know that before asking. The
        // server's own sentence is kept; the code lets the composer offer "post now" instead.
        return {
          ok: false,
          error: `${error.message} Turn off scheduling to post now.`,
          code: 'SCHEDULE_FORBIDDEN',
        };
      }
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not publish that. Try again.' };
  }

  if (created.state === 'SCHEDULED') {
    // Nothing is fanned out until it publishes, so there is nothing to wait for in the feed.
    revalidatePath('/scheduled');
    return { ok: true, code: 'SCHEDULED' };
  }

  const visibleInFeed = await observePostFanout(async (signal) => {
    // The post is committed. An optional visibility probe cannot rotate the session or extend
    // the publishing action indefinitely while the feed endpoint is slow.
    const feed = await api<FeedResponse>('/api/v1/feed?limit=5', { noRetry: true, signal });
    return feed.items.some((item) => item.id === created.id);
  });

  // Backend feed visibility does not prove the browser has rendered its refreshed timeline.
  // Keep the exact publication receipt available independently of either feed; the detail
  // route still verifies the current viewer and audience.
  const publishedReceipt =
    created.state === 'PUBLISHED' && typeof created.id === 'string' && UUID.test(created.id)
      ? {
          publishedPostId: created.id,
          ...(!visibleInFeed ? { publishedFeedPending: true as const } : {}),
        }
      : {};

  // Return the committed result independently of the feed's Flight tree. The composer can settle
  // its local draft, then refresh its current no-store feed without coupling the two operations.
  if (altFailed) {
    // ok stays true so the composer clears — the post exists — while the message says what to fix.
    return {
      ok: true,
      code: 'ALT_TEXT_NOT_SAVED',
      error: 'Posted, but a photo description could not be saved.',
      ...publishedReceipt,
    };
  }
  return { ok: true, ...publishedReceipt };
}

/**
 * Adds or changes a reaction.
 *
 * `PUT` is idempotent server-side: reacting twice with the same type is a 200, not a conflict. That
 * is what makes an optimistic client safe here — a retry after a flaky connection cannot produce a
 * double count.
 */
export async function react(postId: string, reactionType: string): Promise<ActionResult> {
  try {
    await api<ReactionState>(`/api/v1/reactions/POST/${postId}`, {
      method: 'PUT',
      body: { reactionType },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'That did not register. Try again.' };
  }

  revalidatePath('/feed');
  return { ok: true };
}

export async function unreact(postId: string): Promise<ActionResult> {
  try {
    await api<ReactionState>(`/api/v1/reactions/POST/${postId}`, { method: 'DELETE' });
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'That did not register. Try again.' };
  }

  revalidatePath('/feed');
  return { ok: true };
}

/** An explicit current-viewer feed hide. The native service rechecks visibility and non-self. */
export async function hidePostFromFeed(
  postId: string,
  expectedViewerId: string,
): Promise<ActionResult> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const scope = { expectedStatus: 200, rejectRedirect: true, noRetry: true };
  if (!uuid.test(postId) || !uuid.test(expectedViewerId))
    return { ok: false, code: 'FEED_HIDE_SCOPE_CHANGED' };
  try {
    const me = await api<ProfileView>('/api/v1/users/me', scope);
    if (me?.userId !== expectedViewerId) return { ok: false, code: 'FEED_HIDE_SCOPE_CHANGED' };
    const post = await api<PostView>(`/api/v1/posts/${postId}`, scope);
    if (post?.id !== postId || post.isOwn !== false)
      return { ok: false, code: 'FEED_HIDE_SCOPE_CHANGED' };
  } catch {
    return { ok: false, code: 'FEED_HIDE_SCOPE_CHANGED' };
  }
  try {
    const receipt = await api<unknown>('/api/v1/feed/signals/HIDE_POST', {
      method: 'POST',
      body: { postId, feedKind: 'HOME' },
      ...scope,
      expectedStatus: 204,
    });
    if (receipt !== undefined) return { ok: false, code: 'FEED_HIDE_UNCONFIRMED' };
    const me = await api<ProfileView>('/api/v1/users/me', scope);
    if (me?.userId !== expectedViewerId) return { ok: false, code: 'FEED_HIDE_UNCONFIRMED' };
    // A confirmed local dismissal is independent of a competing feed Flight refresh.
    return { ok: true };
  } catch {
    return { ok: false, code: 'FEED_HIDE_UNCONFIRMED' };
  }
}

export interface AudienceCandidate {
  userId: string;
  handle: string;
  name: string;
}

/**
 * The people a custom audience can be picked from: the viewer's friends and followers, merged.
 *
 * `GET /graph/friends/{me}` and `GET /graph/followers/{me}` are the viewer's own lists, so they always
 * resolve for them. Friends return ids only and are hydrated through `/users/summaries`; followers already
 * carry a handle and name. Sorted by name so the list is findable by eye as well as by the filter.
 *
 * Bounded at 200 of each — the server caps a custom audience at 500 members anyway, and a picker longer than
 * that is a mailing list, which is not what this is for.
 */
export async function audienceCandidates(): Promise<
  ActionResult & { people?: AudienceCandidate[] }
> {
  try {
    const me = await api<ProfileView>('/api/v1/users/me');
    if (!me.userId) {
      return { ok: false, error: 'We could not load your friends and followers.' };
    }
    const [friends, followers] = await Promise.all([
      api<FriendView[]>(`/api/v1/graph/friends/${me.userId}?limit=200`).catch(() => []),
      api<GraphMemberView[]>(`/api/v1/graph/followers/${me.userId}?limit=200`).catch(() => []),
    ]);
    const byId = new Map<string, AudienceCandidate>();
    for (const follower of followers) {
      byId.set(follower.userId, {
        userId: follower.userId,
        handle: follower.handle,
        name: follower.displayName || `@${follower.handle}`,
      });
    }
    const missing = friends.map((friend) => friend.userId).filter((id) => !byId.has(id));
    const hydrated = await hydratePeople(missing);
    for (const [id, summary] of hydrated) {
      byId.set(id, { userId: id, handle: summary.handle, name: personName(summary) });
    }
    return {
      ok: true,
      people: [...byId.values()].sort((a, b) => a.name.localeCompare(b.name)),
    };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not load your friends and followers.' };
  }
}
