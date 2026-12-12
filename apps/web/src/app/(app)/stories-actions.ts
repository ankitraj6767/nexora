'use server';

import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type {
  Audience,
  MessageView,
  StoryHighlightDetail,
  StoryHighlightView,
  StoryPollResults,
  StoryView,
} from '@/lib/types';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';

/**
 * Story creation and view-tracking.
 *
 * Text stories post directly; photo and video stories upload through the same signed-URL flow as post photos
 * first, then post the asset id (`createMediaStory`).
 */

export interface CreateStoryState {
  error?: string;
}

/** Reads a text field safely: a non-string entry is treated as absent, not coerced to "[object Object]". */
function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * A sticker as the create forms send it: `MENTION` carries `userId` (the server resolves the handle), `POLL`
 * carries `question` and 2–4 `options`. Positions are fractions of the frame.
 */
export interface StickerDraft {
  kind: 'MENTION' | 'POLL';
  payload: { userId?: string; question?: string; options?: string[] };
  positionX: number;
  positionY: number;
}

const MAX_STICKERS = 12;

/**
 * Parses the stickers a form serialised into a hidden field, keeping only the two kinds the forms offer and
 * clamping positions. The server validates payloads properly; this only stops a malformed field reaching it.
 */
function parseStickers(raw: string): StickerDraft[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (entry): entry is StickerDraft =>
          typeof entry === 'object' &&
          entry !== null &&
          ((entry as StickerDraft).kind === 'MENTION' || (entry as StickerDraft).kind === 'POLL'),
      )
      .slice(0, MAX_STICKERS)
      .map((sticker) => ({
        kind: sticker.kind,
        payload:
          sticker.kind === 'MENTION'
            ? { userId: String(sticker.payload?.userId ?? '') }
            : {
                question: String(sticker.payload?.question ?? ''),
                options: Array.isArray(sticker.payload?.options)
                  ? sticker.payload.options.map((option) => String(option))
                  : [],
              },
        positionX: clampFraction(sticker.positionX),
        positionY: clampFraction(sticker.positionY),
      }));
  } catch {
    return [];
  }
}

function clampFraction(value: unknown): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : 0.5;
  return Math.min(1, Math.max(0, number));
}

export async function createTextStory(
  _previous: CreateStoryState,
  formData: FormData,
): Promise<CreateStoryState> {
  const textBody = field(formData, 'textBody');
  const background = field(formData, 'background');
  const audience = field(formData, 'audience') || 'FOLLOWERS';
  const stickers = parseStickers(field(formData, 'stickers'));

  if (!textBody) {
    return { error: (await getT())('stories.errors.textRequired') };
  }

  try {
    await api<StoryView>('/api/v1/stories', {
      method: 'POST',
      body: {
        kind: 'TEXT',
        textBody,
        ...(background ? { background } : {}),
        audience,
        ...(stickers.length > 0 ? { stickers } : {}),
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not post your story. Try again.' };
  }

  revalidatePath('/stories');
  redirect('/stories');
}

/**
 * Marks a story watched. Fire-and-forget from the viewer: a failed view-mark must not interrupt
 * watching, so this swallows errors.
 */
export async function markStoryViewed(storyId: string, completed: boolean): Promise<void> {
  try {
    await api<void>(`/api/v1/stories/${encodeURIComponent(storyId)}/views`, {
      method: 'POST',
      body: { completed },
    });
  } catch {
    // Non-fatal telemetry.
  }
}

/**
 * Posts a photo or video story from an uploaded asset. The server checks the asset is the caller's and matches the
 * kind; a video keeps transcoding after this returns and plays once it is ready.
 */
export async function createMediaStory(input: {
  mediaAssetId: string;
  video: boolean;
  caption: string;
  audience: string;
  altText: string;
  stickers?: StickerDraft[];
}): Promise<CreateStoryState> {
  const stickers = parseStickers(JSON.stringify(input.stickers ?? []));
  try {
    if (input.altText.trim()) {
      await api(`/api/v1/media/${encodeURIComponent(input.mediaAssetId)}/alt-text`, {
        method: 'PATCH',
        body: { altText: input.altText.trim() },
      });
    }
    await api<StoryView>('/api/v1/stories', {
      method: 'POST',
      body: {
        kind: input.video ? 'VIDEO' : 'PHOTO',
        mediaAssetId: input.mediaAssetId,
        ...(input.caption.trim() ? { textBody: input.caption.trim() } : {}),
        audience: input.audience || 'FOLLOWERS',
        ...(stickers.length > 0 ? { stickers } : {}),
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { error: error.message };
    }
    return { error: 'We could not post your story. Try again.' };
  }
  revalidatePath('/stories');
  redirect('/stories');
}

export interface StoryViewerRow {
  userId: string;
  handle?: string;
  displayName?: string;
  viewedAt: string;
  completed: boolean;
}

/**
 * Who viewed one of the viewer's own stories — `GET /stories/{id}/viewers`, the same endpoint the mobile app's
 * viewer sheet uses. Author-only on the server (anyone else gets a 404), so this is only offered on frames
 * that carry a `viewCount`, which the server sends only to the author.
 */
export async function storyViewers(
  storyId: string,
  cursor?: string,
): Promise<{ ok: boolean; error?: string; items?: StoryViewerRow[]; nextCursor?: string }> {
  try {
    const page = await api<{ items: StoryViewerRow[]; nextCursor?: string | null }>(
      `/api/v1/stories/${encodeURIComponent(storyId)}/viewers?limit=50${
        cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
      }`,
    );
    return { ok: true, items: page.items, nextCursor: page.nextCursor ?? undefined };
  } catch (error) {
    if (error instanceof ApiError) {
      return { ok: false, error: error.message };
    }
    return { ok: false, error: 'We could not load who viewed this story.' };
  }
}

// ---------------------------------------------------------------------------- interactions

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REACTION_KEY = /^[A-Z_]{1,24}$/;
const CURSOR = /^[A-Za-z0-9_\-.=]{1,1024}$/;

type Result<T = object> = { ok: boolean; error?: string; code?: string } & Partial<T>;

async function failure(error: unknown, fallbackKey: MessageKey) {
  if (error instanceof ApiError) {
    return { ok: false, error: error.message, code: error.code };
  }
  return { ok: false, error: (await getT())(fallbackKey) };
}

/**
 * Votes in a story's poll sticker — `PUT /stories/{id}/polls/{stickerId}/vote`. One vote per person; the
 * returned results carry the tally, which a voter may see. `POLL_ALREADY_VOTED` and `STORY_EXPIRED` pass
 * through by code so the viewer can say which.
 */
export async function voteStoryPoll(
  storyId: string,
  stickerId: string,
  optionIndex: number,
): Promise<Result<{ poll: StoryPollResults }>> {
  if (!UUID.test(storyId) || !UUID.test(stickerId) || !Number.isInteger(optionIndex)) {
    return { ok: false, error: (await getT())('stories.poll.voteFailed') };
  }
  try {
    const poll = await api<StoryPollResults>(`/api/v1/stories/${storyId}/polls/${stickerId}/vote`, {
      method: 'PUT',
      body: { optionIndex },
    });
    return { ok: true, poll };
  } catch (error) {
    return failure(error, 'stories.poll.voteFailed');
  }
}

/**
 * Replies to a story — `POST /stories/{id}/replies`, which sends a direct message to the author through every
 * messaging rule (blocks, message requests, WHO_CAN_MESSAGE). The result carries the conversation for a
 * "view in chat" link and deliberately nothing about whether it landed as a request.
 */
export async function replyToStory(
  storyId: string,
  body: string,
): Promise<Result<{ conversationId: string }>> {
  const text = body.trim();
  if (!UUID.test(storyId) || !text) {
    return { ok: false, error: (await getT())('stories.reply.empty') };
  }
  try {
    const result = await api<{ conversationId: string; message: MessageView }>(
      `/api/v1/stories/${storyId}/replies`,
      { method: 'POST', body: { body: text } },
    );
    return { ok: true, conversationId: result.conversationId };
  } catch (error) {
    return failure(error, 'stories.reply.failed');
  }
}

/** Sets or removes the viewer's reaction on a story — `PUT`/`DELETE /reactions/STORY/{id}`. `null` removes. */
export async function setStoryReaction(
  storyId: string,
  reactionType: string | null,
): Promise<Result<{ state: { total?: number; viewerReaction?: string | null } }>> {
  if (!UUID.test(storyId) || (reactionType !== null && !REACTION_KEY.test(reactionType))) {
    return { ok: false, error: (await getT())('stories.reactFailed') };
  }
  try {
    const state =
      reactionType === null
        ? await api<{ total?: number; viewerReaction?: string | null }>(
            `/api/v1/reactions/STORY/${storyId}`,
            { method: 'DELETE' },
          )
        : await api<{ total?: number; viewerReaction?: string | null }>(
            `/api/v1/reactions/STORY/${storyId}`,
            { method: 'PUT', body: { reactionType } },
          );
    return { ok: true, state: state ?? {} };
  } catch (error) {
    return failure(error, 'stories.reactFailed');
  }
}

// ---------------------------------------------------------------------------- archive

/** One page of the caller's own archive — `GET /stories/archive`, newest first, cursor-paged. */
export async function storyArchivePage(
  cursor?: string,
): Promise<Result<{ items: StoryView[]; nextCursor?: string; accessDenied?: true }>> {
  if (cursor && !CURSOR.test(cursor)) {
    return { ok: false, error: (await getT())('stories.archive.loadError') };
  }
  try {
    const page = await api<{ items: StoryView[]; nextCursor?: string | null }>(
      `/api/v1/stories/archive?limit=30${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    return { ok: true, items: page.items, nextCursor: page.nextCursor ?? undefined };
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      return { ...(await failure(error, 'stories.archive.loadError')), accessDenied: true };
    }
    return failure(error, 'stories.archive.loadError');
  }
}

// ---------------------------------------------------------------------------- highlights

/** An account's highlights, gated for the caller — `GET /stories/users/{id}/highlights`. */
export async function userHighlights(
  userId: string,
): Promise<Result<{ items: StoryHighlightView[] }>> {
  if (!UUID.test(userId)) {
    return { ok: false, error: (await getT())('stories.highlights.loadError') };
  }
  try {
    const items = await api<StoryHighlightView[]>(`/api/v1/stories/users/${userId}/highlights`);
    return { ok: true, items };
  } catch (error) {
    return failure(error, 'stories.highlights.loadError');
  }
}

/** One highlight with the stories the caller may see. */
export async function highlightDetail(
  highlightId: string,
): Promise<Result<{ detail: StoryHighlightDetail }>> {
  if (!UUID.test(highlightId)) {
    return { ok: false, error: (await getT())('stories.highlights.loadError') };
  }
  try {
    const detail = await api<StoryHighlightDetail>(`/api/v1/stories/highlights/${highlightId}`);
    return { ok: true, detail };
  } catch (error) {
    return failure(error, 'stories.highlights.loadError');
  }
}

function revalidateHighlights() {
  revalidatePath('/stories/archive');
  revalidatePath('/u/[handle]', 'page');
}

/** Creates a highlight from one or more of the caller's own stories. */
export async function createHighlight(input: {
  title: string;
  audience: Audience;
  storyIds: string[];
}): Promise<Result<{ highlight: StoryHighlightView }>> {
  const title = input.title.trim();
  if (!title || input.storyIds.length === 0 || !input.storyIds.every((id) => UUID.test(id))) {
    return { ok: false, error: (await getT())('stories.highlights.titleRequired') };
  }
  try {
    const highlight = await api<StoryHighlightView>('/api/v1/stories/highlights', {
      method: 'POST',
      body: { title, audience: input.audience, storyIds: input.storyIds },
    });
    revalidateHighlights();
    return { ok: true, highlight };
  } catch (error) {
    return failure(error, 'stories.highlights.saveFailed');
  }
}

/** Renames a highlight, changes its audience, or picks its cover. Absent fields are unchanged. */
export async function updateHighlight(
  highlightId: string,
  changes: { title?: string; audience?: Audience; coverStoryId?: string },
): Promise<Result<{ highlight: StoryHighlightView }>> {
  if (!UUID.test(highlightId) || (changes.coverStoryId && !UUID.test(changes.coverStoryId))) {
    return { ok: false, error: (await getT())('stories.highlights.saveFailed') };
  }
  try {
    const highlight = await api<StoryHighlightView>(`/api/v1/stories/highlights/${highlightId}`, {
      method: 'PATCH',
      body: {
        ...(changes.title !== undefined ? { title: changes.title.trim() } : {}),
        ...(changes.audience ? { audience: changes.audience } : {}),
        ...(changes.coverStoryId ? { coverStoryId: changes.coverStoryId } : {}),
      },
    });
    revalidateHighlights();
    return { ok: true, highlight };
  } catch (error) {
    return failure(error, 'stories.highlights.saveFailed');
  }
}

/** Sets the profile order. Must list every one of the caller's highlights once. */
export async function reorderHighlights(
  highlightIds: string[],
): Promise<Result<{ items: StoryHighlightView[] }>> {
  if (!highlightIds.every((id) => UUID.test(id))) {
    return { ok: false, error: (await getT())('stories.highlights.saveFailed') };
  }
  try {
    const items = await api<StoryHighlightView[]>('/api/v1/stories/highlights/order', {
      method: 'PUT',
      body: { highlightIds },
    });
    revalidateHighlights();
    return { ok: true, items };
  } catch (error) {
    return failure(error, 'stories.highlights.saveFailed');
  }
}

/** Deletes a highlight. The stories in it are untouched. */
export async function deleteHighlight(highlightId: string): Promise<Result> {
  if (!UUID.test(highlightId)) {
    return { ok: false, error: (await getT())('stories.highlights.saveFailed') };
  }
  try {
    await api<void>(`/api/v1/stories/highlights/${highlightId}`, { method: 'DELETE' });
    revalidateHighlights();
    return { ok: true };
  } catch (error) {
    return failure(error, 'stories.highlights.saveFailed');
  }
}

/** Adds one of the caller's stories to a highlight. Idempotent. */
export async function addStoryToHighlight(
  highlightId: string,
  storyId: string,
): Promise<Result<{ highlight: StoryHighlightView }>> {
  if (!UUID.test(highlightId) || !UUID.test(storyId)) {
    return { ok: false, error: (await getT())('stories.highlights.saveFailed') };
  }
  try {
    const highlight = await api<StoryHighlightView>(
      `/api/v1/stories/highlights/${highlightId}/stories`,
      { method: 'POST', body: { storyId } },
    );
    revalidateHighlights();
    return { ok: true, highlight };
  } catch (error) {
    return failure(error, 'stories.highlights.saveFailed');
  }
}

/** Takes a story out of a highlight. */
export async function removeStoryFromHighlight(
  highlightId: string,
  storyId: string,
): Promise<Result> {
  if (!UUID.test(highlightId) || !UUID.test(storyId)) {
    return { ok: false, error: (await getT())('stories.highlights.saveFailed') };
  }
  try {
    await api<void>(`/api/v1/stories/highlights/${highlightId}/stories/${storyId}`, {
      method: 'DELETE',
    });
    revalidateHighlights();
    return { ok: true };
  } catch (error) {
    return failure(error, 'stories.highlights.saveFailed');
  }
}
