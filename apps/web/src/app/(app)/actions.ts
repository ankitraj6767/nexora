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
}

/**
 * How long to wait for the outbox drain to fan a new post out before refreshing the feed.
 *
 * The drain polls on a ~1s fixed delay, so this needs to outlast one cycle with headroom. It is a
 * ceiling, not a sleep: the wait ends the moment the post is visible.
 */
const FANOUT_WAIT_ATTEMPTS = 8;
const FANOUT_WAIT_INTERVAL_MS = 400;

/**
 * Waits until a just-created post is actually in the author's own feed.
 *
 * <h2>Why this is needed at all</h2>
 * Creating a post commits a row and an outbox event; the timeline row that the feed reads is written
 * later, by the drain worker. So at the instant `POST /posts` returns, the feed genuinely does not
 * contain the post yet.
 *
 * That matters because `revalidatePath` is a single event, not a subscription. Calling it
 * immediately — which is what this action used to do — invalidates the cache and re-renders against
 * a feed that does not include the new post, and then nothing ever revalidates again. The post stays
 * invisible until the user happens to reload, which reads exactly like the post was lost. Every feed
 * E2E test failed on this, and the composer clearing successfully made it look like the post had
 * been published fine.
 *
 * <h2>Why polling here, rather than rendering the post optimistically</h2>
 * The API returns the created `PostView`, so the client could prepend it and feel instant. That was
 * the alternative considered. It needs the composer and the server-rendered list to share state, plus
 * reconciliation to drop the local copy once the server catches up — and when that reconciliation is
 * wrong the post either appears twice or lingers forever. A bounded wait has neither failure mode,
 * and the button already shows "Posting…", so the wait is visible rather than mysterious.
 *
 * The cost is honest and worth stating: this holds the action open for roughly one drain cycle and
 * spends a few small feed reads. If posting volume ever makes that matter, the fix is a push signal
 * from the drain, not a shorter timeout here.
 *
 * @returns true if the post was observed in the feed, false if the budget ran out
 */
async function waitForFanout(postId: string): Promise<boolean> {
  for (let attempt = 0; attempt < FANOUT_WAIT_ATTEMPTS; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, FANOUT_WAIT_INTERVAL_MS));

    try {
      // Small page: this only needs to know whether the newest entry has landed, and the author's
      // own post is the most recent thing in their own timeline.
      const feed = await api<FeedResponse>('/api/v1/feed?limit=5');
      if (feed.items.some((item) => item.id === postId)) {
        return true;
      }
    } catch {
      // A failed probe is not a failed post. The post is already committed; keep waiting and let the
      // revalidation below happen regardless.
    }
  }
  return false;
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

  await waitForFanout(created.id);

  // Revalidate even if the wait timed out. The post is committed either way, so refreshing is still
  // the best available action — it just may take one more navigation to show up.
  revalidatePath('/feed');
  if (altFailed) {
    // ok stays true so the composer clears — the post exists — while the message says what to fix.
    return {
      ok: true,
      code: 'ALT_TEXT_NOT_SAVED',
      error: 'Posted, but a photo description could not be saved.',
    };
  }
  return { ok: true };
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

/**
 * Hides a post, or tells the feed the viewer is not interested.
 *
 * Both have real effect server-side — `HIDE_POST` is a hard filter applied before ranking, and
 * `NOT_INTERESTED` feeds the repetition penalty. Neither is a placeholder, which is why they are
 * offered in the UI at all.
 */
export async function feedSignal(
  signal: 'NOT_INTERESTED' | 'HIDE_POST' | 'HIDE_AUTHOR',
  postId: string,
): Promise<ActionResult> {
  try {
    await api<void>(`/api/v1/feed/signals/${signal}`, {
      method: 'POST',
      body: { postId, feedKind: 'HOME' },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not record that. Try again.' };
  }

  revalidatePath('/feed');
  return { ok: true };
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
