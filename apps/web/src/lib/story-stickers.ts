/**
 * Pure rules for the stickers the web create forms can put on a story: @mentions and one poll.
 *
 * The limits mirror the server's (StoryStickerRules, StoryService.MAX_STICKERS) so a mistake shows in the form
 * first; the server re-validates everything and is the authority. A mention sends only the account id — the
 * server resolves the handle it shows.
 *
 * Positions are the sticker's centre as fractions of the frame, `positionX`/`positionY` in [0, 1], exactly as the
 * viewer places them (`StoryStickers`, centred with a translate). Each sticker starts at an automatic spot —
 * mentions stacked near the top, the poll in the lower third — and the author can drag or nudge it in the
 * preview. Every position is clamped to the kind's safe area, so a sticker cannot be pushed under the viewer's
 * progress bar and header or its reply bar, or half off the frame. The mobile composer uses the same numbers
 * (`story_sticker_layout.dart`).
 */

export const POLL_QUESTION_MAX = 80;
export const POLL_OPTION_MAX = 30;
export const POLL_OPTIONS_MIN = 2;
export const POLL_OPTIONS_MAX = 4;
export const MAX_STICKERS = 12;

/** One keyboard nudge, as a fraction of the frame; Shift moves {@link NUDGE_LARGE}. */
export const NUDGE_STEP = 0.02;
export const NUDGE_LARGE = 0.1;

export type StickerKind = 'MENTION' | 'POLL';

export interface MentionDraft {
  userId: string;
  handle: string;
  name: string;
}

export interface PollDraft {
  question: string;
  options: string[];
}

/** A sticker's centre, as fractions of the frame. */
export interface StickerPosition {
  x: number;
  y: number;
}

/** The rectangle a sticker's centre may occupy. */
export interface SafeArea {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Where each kind's centre may sit. The top 10% is the viewer's progress bar and header, the bottom 10% its reply
 * bar; a poll is much wider than a mention, so its centre is kept nearer the middle to keep the whole card in frame.
 */
export const SAFE_AREAS: Record<StickerKind, SafeArea> = {
  MENTION: { minX: 0.12, maxX: 0.88, minY: 0.12, maxY: 0.88 },
  POLL: { minX: 0.3, maxX: 0.7, minY: 0.18, maxY: 0.82 },
};

/** The wire shape `createTextStory` / `createMediaStory` accept. */
export interface StickerPayloadDraft {
  kind: StickerKind;
  payload: { userId?: string; question?: string; options?: string[] };
  positionX: number;
  positionY: number;
}

/** A sticker as the preview shows it: the draft, a stable key for its position, and a label. */
export interface PlacedSticker {
  key: string;
  kind: StickerKind;
  label: string;
  position: StickerPosition;
}

/** Code points, as the server counts them. */
function length(value: string): number {
  return Array.from(value).length;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return (min + max) / 2;
  return Math.min(max, Math.max(min, value));
}

/** Four decimals: finer than any screen, and a short payload. */
function round(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** Whether a poll draft would pass the server's rules: a question, 2–4 distinct non-blank answers, lengths. */
export function pollIsValid(poll: PollDraft): boolean {
  const question = poll.question.trim();
  const options = poll.options.map((option) => option.trim());
  if (!question || length(question) > POLL_QUESTION_MAX) return false;
  if (options.length < POLL_OPTIONS_MIN || options.length > POLL_OPTIONS_MAX) return false;
  if (options.some((option) => !option || length(option) > POLL_OPTION_MAX)) return false;
  const lowered = options.map((option) => option.toLocaleLowerCase());
  return new Set(lowered).size === lowered.length;
}

/** The position key of a mention: stable across re-renders and removals of other stickers. */
export function mentionKey(userId: string): string {
  return `mention:${userId}`;
}

/** The position key of the one poll. */
export const POLL_KEY = 'poll';

/** Keeps a position inside the kind's safe area, rounded. */
export function clampToSafeArea(kind: StickerKind, position: StickerPosition): StickerPosition {
  const area = SAFE_AREAS[kind];
  return {
    x: round(clamp(position.x, area.minX, area.maxX)),
    y: round(clamp(position.y, area.minY, area.maxY)),
  };
}

/** Where a sticker starts before the author moves it: mentions stacked near the top, the poll in the lower third. */
export function defaultPosition(kind: StickerKind, index: number): StickerPosition {
  if (kind === 'POLL') return clampToSafeArea(kind, { x: 0.5, y: 0.7 });
  return clampToSafeArea(kind, { x: 0.5, y: Math.min(0.55, 0.14 + index * 0.08) });
}

/**
 * The position a keyboard key moves a sticker to, or null for a key that does not move it.
 *
 * Arrow keys move by {@link NUDGE_STEP} (Shift: {@link NUDGE_LARGE}); Home/End jump to the left/right edge of the
 * safe area and PageUp/PageDown to its top/bottom. Physical directions — a position is a point on the picture,
 * which does not mirror in a right-to-left layout.
 */
export function nudge(
  kind: StickerKind,
  position: StickerPosition,
  key: string,
  large = false,
): StickerPosition | null {
  const step = large ? NUDGE_LARGE : NUDGE_STEP;
  const area = SAFE_AREAS[kind];
  let next: StickerPosition;
  switch (key) {
    case 'ArrowLeft':
      next = { x: position.x - step, y: position.y };
      break;
    case 'ArrowRight':
      next = { x: position.x + step, y: position.y };
      break;
    case 'ArrowUp':
      next = { x: position.x, y: position.y - step };
      break;
    case 'ArrowDown':
      next = { x: position.x, y: position.y + step };
      break;
    case 'Home':
      next = { x: area.minX, y: position.y };
      break;
    case 'End':
      next = { x: area.maxX, y: position.y };
      break;
    case 'PageUp':
      next = { x: position.x, y: area.minY };
      break;
    case 'PageDown':
      next = { x: position.x, y: area.maxY };
      break;
    default:
      return null;
  }
  return clampToSafeArea(kind, next);
}

/** The frame position under a pointer, from the frame's client rectangle, clamped to the kind's safe area. */
export function positionFromPointer(
  kind: StickerKind,
  clientX: number,
  clientY: number,
  frame: { left: number; top: number; width: number; height: number },
): StickerPosition {
  if (frame.width <= 0 || frame.height <= 0) return defaultPosition(kind, 0);
  return clampToSafeArea(kind, {
    x: (clientX - frame.left) / frame.width,
    y: (clientY - frame.top) / frame.height,
  });
}

/** A position as whole percentages from the left and top, for the accessible announcement. */
export function positionPercent(position: StickerPosition): { x: number; y: number } {
  return { x: Math.round(position.x * 100), y: Math.round(position.y * 100) };
}

/**
 * The stickers in send order, each at its chosen position (or its automatic one), capped at {@link MAX_STICKERS}
 * with the poll always kept.
 */
export function placeStickers(
  mentions: MentionDraft[],
  poll: PollDraft | null,
  positions: Readonly<Record<string, StickerPosition>> = {},
): PlacedSticker[] {
  const mentionRoom = MAX_STICKERS - (poll ? 1 : 0);
  const placed: PlacedSticker[] = mentions.slice(0, mentionRoom).map((mention, index) => {
    const key = mentionKey(mention.userId);
    const chosen = positions[key];
    return {
      key,
      kind: 'MENTION',
      label: `@${mention.handle}`,
      position: chosen ? clampToSafeArea('MENTION', chosen) : defaultPosition('MENTION', index),
    };
  });
  if (poll) {
    const chosen = positions[POLL_KEY];
    placed.push({
      key: POLL_KEY,
      kind: 'POLL',
      label: poll.question.trim(),
      position: chosen ? clampToSafeArea('POLL', chosen) : defaultPosition('POLL', 0),
    });
  }
  return placed;
}

/** Builds the drafts to send, capped at {@link MAX_STICKERS} with the poll always kept. */
export function buildStickers(
  mentions: MentionDraft[],
  poll: PollDraft | null,
  positions: Readonly<Record<string, StickerPosition>> = {},
): StickerPayloadDraft[] {
  const placed = placeStickers(mentions, poll, positions);
  const mentionsByKey = new Map(mentions.map((mention) => [mentionKey(mention.userId), mention]));
  return placed.map((sticker) => {
    if (sticker.kind === 'POLL' && poll) {
      return {
        kind: 'POLL',
        payload: {
          question: poll.question.trim(),
          options: poll.options.map((option) => option.trim()),
        },
        positionX: sticker.position.x,
        positionY: sticker.position.y,
      };
    }
    return {
      kind: 'MENTION',
      payload: { userId: mentionsByKey.get(sticker.key)?.userId },
      positionX: sticker.position.x,
      positionY: sticker.position.y,
    };
  });
}
