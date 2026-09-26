'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type { FeedResponse, PostView, ReactionState } from '@/lib/types';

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

  if (body === '' && mediaAssetIds.length === 0) {
    return { ok: false, error: 'Write something or add a photo first.' };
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
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message, code: error.code };
    }
    return { ok: false, error: 'We could not publish that. Try again.' };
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
