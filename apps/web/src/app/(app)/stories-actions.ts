'use server';

import { revalidatePath } from 'next/cache';
import { api, ApiError } from '@/lib/api';
import type {
  Audience,
  MessageView,
  MediaView,
  ProfileView,
  ReactionState,
  StoryHighlightDetail,
  StoryHighlightView,
  StoryPollResults,
  StoryView,
} from '@/lib/types';
import { getT } from '@/i18n/server';
import type { MessageKey } from '@/i18n/translate';
import { confirmedStoryPollVote, validStoryPollOptions } from '@/lib/story-poll-receipt';

/**
 * Story creation and view-tracking.
 *
 * Text stories post directly; photo and video stories upload through the same signed-URL flow as post photos
 * first, then post the asset id (`createMediaStory`).
 */

export type CreateStoryState =
  | { ok: true; id: string }
  | { ok: false; error: string; unconfirmed?: boolean };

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

const CREATE_AUDIENCES = ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'CLOSE_FRIENDS'];

async function currentStoryAuthor(expectedViewerId: string): Promise<boolean> {
  if (typeof expectedViewerId !== 'string' || !UUID.test(expectedViewerId)) return false;
  try {
    const me = await api<ProfileView>('/api/v1/users/me', {
      expectedStatus: 200,
      rejectRedirect: true,
    });
    return me?.userId === expectedViewerId;
  } catch {
    return false;
  }
}

type StoryPublishInput = {
  kind: 'TEXT' | 'PHOTO' | 'VIDEO';
  mediaAssetId?: string;
  textBody?: string;
  background?: string;
  audience: string;
  stickers?: StickerDraft[];
};

/** Persisted stickers are independently identified; matching does not depend on database row order. */
function confirmedStickers(story: StoryView, requested: StickerDraft[]): boolean {
  const remaining = Array.isArray(story.stickers) ? [...story.stickers] : [];
  if (
    remaining.length !== requested.length ||
    remaining.some((sticker) => typeof sticker?.id !== 'string' || !UUID.test(sticker.id)) ||
    new Set(remaining.map((sticker) => sticker.id)).size !== remaining.length
  )
    return false;
  return requested.every((draft) => {
    const match = remaining.findIndex(
      (sticker) =>
        sticker.kind === draft.kind &&
        typeof sticker.positionX === 'number' &&
        Math.abs(sticker.positionX - draft.positionX) < 1e-6 &&
        typeof sticker.positionY === 'number' &&
        Math.abs(sticker.positionY - draft.positionY) < 1e-6 &&
        (draft.kind === 'MENTION'
          ? sticker.payload?.userId === draft.payload.userId
          : sticker.payload?.question === draft.payload.question?.trim() &&
            Array.isArray(sticker.payload?.options) &&
            JSON.stringify(sticker.payload.options) ===
              JSON.stringify(draft.payload.options?.map((option) => option.trim()))),
    );
    if (match < 0) return false;
    remaining.splice(match, 1);
    return true;
  });
}

async function publishStory(
  expectedViewerId: string,
  input: StoryPublishInput,
): Promise<CreateStoryState> {
  const t = await getT();
  const unknown = { ok: false, error: t('stories.shareUnconfirmed'), unconfirmed: true } as const;
  try {
    const story = await api<StoryView>('/api/v1/stories', {
      method: 'POST',
      body: input,
      expectedStatus: 201,
      noRetry: true,
      rejectRedirect: true,
    });
    if (
      typeof story?.id !== 'string' ||
      !UUID.test(story.id) ||
      story.authorId !== expectedViewerId ||
      story.kind !== input.kind ||
      story.audience !== input.audience ||
      (story.textBody ?? '') !== (input.textBody ?? '') ||
      (story.background ?? '') !== (input.background ?? '') ||
      (input.kind === 'TEXT'
        ? story.media != null
        : !story.media ||
          story.media.id !== input.mediaAssetId ||
          story.media.kind !== (input.kind === 'VIDEO' ? 'VIDEO' : 'IMAGE')) ||
      !Number.isFinite(Date.parse(story.createdAt)) ||
      !Number.isFinite(Date.parse(story.expiresAt)) ||
      Date.parse(story.expiresAt) <= Date.parse(story.createdAt) ||
      !confirmedStickers(story, input.stickers ?? [])
    )
      return unknown;
    return { ok: true, id: story.id };
  } catch (error) {
    // A lost response may follow an actual create. Never replay a story publication.
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
    ) {
      return { ok: false, error: error.message };
    }
    return unknown;
  }
}

export async function createTextStory(
  expectedViewerId: string,
  formData: FormData,
): Promise<CreateStoryState> {
  const textBody = field(formData, 'textBody');
  const background = field(formData, 'background');
  const audience = field(formData, 'audience') || 'FOLLOWERS';
  const stickers = parseStickers(field(formData, 'stickers'));
  const t = await getT();
  if (!textBody) return { ok: false, error: t('stories.errors.textRequired') };
  if (
    textBody.length > 280 ||
    !CREATE_AUDIENCES.includes(audience) ||
    !(await currentStoryAuthor(expectedViewerId))
  )
    return { ok: false, error: t('composer.publishFailed') };
  return publishStory(expectedViewerId, {
    kind: 'TEXT',
    textBody,
    ...(background ? { background } : {}),
    audience,
    ...(stickers.length ? { stickers } : {}),
  });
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
  expectedViewerId: string;
  mediaAssetId: string;
  video: boolean;
  caption: string;
  audience: string;
  altText: string;
  stickers?: StickerDraft[];
}): Promise<CreateStoryState> {
  const t = await getT();
  if (
    !input ||
    typeof input.mediaAssetId !== 'string' ||
    !UUID.test(input.mediaAssetId) ||
    typeof input.video !== 'boolean' ||
    typeof input.caption !== 'string' ||
    input.caption.trim().length > 280 ||
    typeof input.altText !== 'string' ||
    !CREATE_AUDIENCES.includes(input.audience) ||
    !(await currentStoryAuthor(input.expectedViewerId))
  )
    return { ok: false, error: t('composer.publishFailed') };
  const stickers = parseStickers(JSON.stringify(input.stickers ?? []));
  const altText = input.altText.trim();
  if (altText) {
    try {
      const media = await api<MediaView>(`/api/v1/media/${input.mediaAssetId}/alt-text`, {
        method: 'PATCH',
        body: { altText },
        expectedStatus: 200,
        noRetry: true,
        rejectRedirect: true,
      });
      if (
        media?.id !== input.mediaAssetId ||
        media.kind !== (input.video ? 'VIDEO' : 'IMAGE') ||
        media.altText !== altText
      )
        return { ok: false, error: t('reels.altTextUnconfirmed') };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof ApiError &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 408
            ? (error.fieldMessage('altText') ?? error.message)
            : t('reels.altTextUnconfirmed'),
      };
    }
  }
  return publishStory(input.expectedViewerId, {
    kind: input.video ? 'VIDEO' : 'PHOTO',
    mediaAssetId: input.mediaAssetId,
    ...(input.caption.trim() ? { textBody: input.caption.trim() } : {}),
    audience: input.audience,
    ...(stickers.length ? { stickers } : {}),
  });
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
  expectedViewerId: string,
  expectedOptions: string[],
): Promise<Result<{ poll: StoryPollResults }>> {
  const t = await getT();
  if (
    typeof storyId !== 'string' ||
    !UUID.test(storyId) ||
    typeof stickerId !== 'string' ||
    !UUID.test(stickerId) ||
    !validStoryPollOptions(expectedOptions) ||
    !Number.isInteger(optionIndex) ||
    optionIndex < 0 ||
    optionIndex >= expectedOptions.length ||
    !(await currentStoryAuthor(expectedViewerId))
  )
    return { ok: false, error: t('stories.poll.voteFailed') };
  const unknown = {
    ok: false,
    code: 'STORY_POLL_UNCONFIRMED',
    error: t('stories.poll.voteUnconfirmed'),
  };
  try {
    const raw = await api<StoryPollResults>(`/api/v1/stories/${storyId}/polls/${stickerId}/vote`, {
      method: 'PUT',
      body: { optionIndex },
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    const poll = confirmedStoryPollVote(raw, expectedOptions, optionIndex);
    return poll ? { ok: true, poll } : unknown;
  } catch (error) {
    // A known one-vote/expiry refusal must not fabricate a selection. The viewer checks their poll.
    if (
      error instanceof ApiError &&
      ['POLL_ALREADY_VOTED', 'STORY_EXPIRED', 'POLL_CLOSED'].includes(error.code)
    )
      return failure(error, 'stories.poll.voteFailed');
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
    )
      return failure(error, 'stories.poll.voteFailed');
    return unknown;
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
  expectedViewerId: string,
  clientId: string,
): Promise<Result<{ conversationId: string; messageId: string }>> {
  const t = await getT();
  if (typeof body !== 'string' || !body.trim())
    return { ok: false, error: t('stories.reply.empty') };
  const text = body.trim();
  if (
    typeof storyId !== 'string' ||
    !UUID.test(storyId) ||
    typeof clientId !== 'string' ||
    !UUID.test(clientId) ||
    Array.from(text).length > 1000 ||
    !(await currentStoryAuthor(expectedViewerId))
  )
    return { ok: false, error: t('stories.reply.failed') };
  const unknown = {
    ok: false,
    code: 'STORY_REPLY_UNCONFIRMED',
    error: t('stories.reply.unconfirmed'),
  };
  try {
    const result = await api<{ conversationId: string; message: MessageView }>(
      `/api/v1/stories/${storyId}/replies`,
      {
        method: 'POST',
        body: { body: text, clientId },
        expectedStatus: 201,
        rejectRedirect: true,
        noRetry: true,
      },
    );
    const message = result?.message;
    if (
      typeof result?.conversationId !== 'string' ||
      !UUID.test(result.conversationId) ||
      typeof message?.id !== 'string' ||
      !UUID.test(message.id) ||
      message.conversationId !== result.conversationId ||
      message.senderId !== expectedViewerId ||
      message.kind !== 'STORY_REPLY' ||
      message.storyId !== storyId ||
      message.clientId !== clientId ||
      message.body !== text ||
      message.deletedForEveryone !== false ||
      message.pendingReview !== false ||
      message.editedFlag !== false ||
      !Array.isArray(message.media) ||
      message.media.length !== 0 ||
      !Number.isFinite(Date.parse(message.sentAt))
    )
      return unknown;
    // No delivery or request-status information is returned by the server or inferred here.
    return { ok: true, conversationId: result.conversationId, messageId: message.id };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
    )
      return failure(error, 'stories.reply.failed');
    return unknown;
  }
}

/** The current account's exact reaction receipt; do not optimistically infer the selected key. */
export async function setStoryReaction(
  storyId: string,
  reactionType: string | null,
  expectedViewerId: string,
): Promise<Result<{ state: ReactionState }>> {
  const t = await getT();
  if (
    typeof storyId !== 'string' ||
    !UUID.test(storyId) ||
    (reactionType !== null &&
      (typeof reactionType !== 'string' || !REACTION_KEY.test(reactionType))) ||
    !(await currentStoryAuthor(expectedViewerId))
  )
    return { ok: false, error: t('stories.reactFailed') };
  const unknown = {
    ok: false,
    code: 'STORY_REACTION_UNCONFIRMED',
    error: t('stories.reactionUnconfirmed'),
  };
  try {
    const state = await api<ReactionState>(`/api/v1/reactions/STORY/${storyId}`, {
      method: reactionType === null ? 'DELETE' : 'PUT',
      ...(reactionType === null ? {} : { body: { reactionType } }),
      expectedStatus: 200,
      rejectRedirect: true,
      noRetry: true,
    });
    if (
      !state ||
      !Number.isSafeInteger(state.total) ||
      state.total < 0 ||
      !state.breakdown ||
      typeof state.breakdown !== 'object' ||
      Array.isArray(state.breakdown) ||
      Object.values(state.breakdown).some((n) => !Number.isSafeInteger(n) || n <= 0) ||
      Object.values(state.breakdown).reduce((sum, n) => sum + n, 0) !== state.total ||
      (state.ownReaction ?? null) !== reactionType ||
      (reactionType !== null && (state.breakdown[reactionType] ?? 0) < 1)
    )
      return unknown;
    return { ok: true, state };
  } catch (error) {
    if (
      error instanceof ApiError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![404, 408, 409].includes(error.status)
    )
      return failure(error, 'stories.reactFailed');
    return unknown;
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
