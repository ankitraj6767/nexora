import { describe, expect, it } from 'vitest';
import {
  MAX_STICKERS,
  NUDGE_LARGE,
  NUDGE_STEP,
  POLL_KEY,
  POLL_OPTION_MAX,
  POLL_QUESTION_MAX,
  SAFE_AREAS,
  buildStickers,
  clampToSafeArea,
  defaultPosition,
  mentionKey,
  nudge,
  placeStickers,
  pollIsValid,
  positionFromPointer,
  positionPercent,
} from './story-stickers';

describe('pollIsValid', () => {
  it('accepts a question with two to four distinct answers', () => {
    expect(pollIsValid({ question: 'Tea or coffee?', options: ['Tea', 'Coffee'] })).toBe(true);
    expect(pollIsValid({ question: 'Pick one', options: ['A', 'B', 'C', 'D'] })).toBe(true);
  });

  it('rejects a blank question or a blank answer', () => {
    expect(pollIsValid({ question: '   ', options: ['A', 'B'] })).toBe(false);
    expect(pollIsValid({ question: 'Q', options: ['A', ' '] })).toBe(false);
  });

  it('rejects fewer than two or more than four answers', () => {
    expect(pollIsValid({ question: 'Q', options: ['A'] })).toBe(false);
    expect(pollIsValid({ question: 'Q', options: ['A', 'B', 'C', 'D', 'E'] })).toBe(false);
  });

  it('rejects duplicate answers, ignoring case and surrounding space', () => {
    expect(pollIsValid({ question: 'Q', options: ['Yes', ' yes '] })).toBe(false);
  });

  it('counts length in code points, like the server', () => {
    const emoji = '😀'.repeat(POLL_OPTION_MAX);
    expect(pollIsValid({ question: 'Q', options: [emoji, 'B'] })).toBe(true);
    expect(pollIsValid({ question: 'Q', options: [`${emoji}😀`, 'B'] })).toBe(false);
    expect(pollIsValid({ question: 'q'.repeat(POLL_QUESTION_MAX + 1), options: ['A', 'B'] })).toBe(
      false,
    );
  });
});

describe('buildStickers', () => {
  const mention = (n: number) => ({ userId: `id-${n}`, handle: `h${n}`, name: `N${n}` });

  it('sends only the account id for a mention, never the handle', () => {
    const [sticker] = buildStickers([mention(1)], null);
    expect(sticker).toMatchObject({ kind: 'MENTION', payload: { userId: 'id-1' } });
    expect(sticker?.payload).not.toHaveProperty('handle');
  });

  it('trims the poll and keeps it after the mentions', () => {
    const stickers = buildStickers([mention(1)], { question: ' Q ', options: [' A', 'B '] });
    expect(stickers.map((sticker) => sticker.kind)).toEqual(['MENTION', 'POLL']);
    expect(stickers[1]?.payload).toEqual({ question: 'Q', options: ['A', 'B'] });
  });

  it('sends the position the author chose, clamped to the safe area, and defaults the rest', () => {
    const stickers = buildStickers(
      [mention(1), mention(2)],
      { question: 'Q', options: ['A', 'B'] },
      { [mentionKey('id-2')]: { x: 0.25, y: 0.4 }, [POLL_KEY]: { x: 0.02, y: 1.4 } },
    );
    expect(stickers[0]).toMatchObject({
      positionX: 0.5,
      positionY: defaultPosition('MENTION', 0).y,
    });
    expect(stickers[1]).toMatchObject({ positionX: 0.25, positionY: 0.4 });
    expect(stickers[2]).toMatchObject({
      kind: 'POLL',
      positionX: SAFE_AREAS.POLL.minX,
      positionY: SAFE_AREAS.POLL.maxY,
    });
  });

  it('keeps a moved mention where it was when an earlier one is removed', () => {
    const positions = { [mentionKey('id-2')]: { x: 0.3, y: 0.3 } };
    const before = buildStickers([mention(1), mention(2)], null, positions);
    const after = buildStickers([mention(2)], null, positions);
    expect(after[0]).toMatchObject({
      positionX: before[1]?.positionX,
      positionY: before[1]?.positionY,
    });
  });

  it('keeps positions inside the frame and caps the set, keeping the poll', () => {
    const many = Array.from({ length: MAX_STICKERS + 3 }, (_, index) => mention(index));
    const stickers = buildStickers(many, { question: 'Q', options: ['A', 'B'] });
    expect(stickers).toHaveLength(MAX_STICKERS);
    expect(stickers.at(-1)?.kind).toBe('POLL');
    for (const sticker of stickers) {
      expect(sticker.positionX).toBeGreaterThanOrEqual(0);
      expect(sticker.positionX).toBeLessThanOrEqual(1);
      expect(sticker.positionY).toBeGreaterThanOrEqual(0);
      expect(sticker.positionY).toBeLessThanOrEqual(1);
    }
  });
});

describe('sticker positions', () => {
  it('clamps every kind into its safe area and inside [0, 1]', () => {
    for (const kind of ['MENTION', 'POLL'] as const) {
      const area = SAFE_AREAS[kind];
      expect(clampToSafeArea(kind, { x: -3, y: 9 })).toEqual({ x: area.minX, y: area.maxY });
      expect(clampToSafeArea(kind, { x: Number.NaN, y: 0.5 }).x).toBeCloseTo(
        (area.minX + area.maxX) / 2,
      );
      expect(area.minX).toBeGreaterThanOrEqual(0);
      expect(area.maxX).toBeLessThanOrEqual(1);
      expect(area.minY).toBeGreaterThanOrEqual(0);
      expect(area.maxY).toBeLessThanOrEqual(1);
    }
    expect(clampToSafeArea('MENTION', { x: 0.123456, y: 0.5 })).toEqual({ x: 0.1235, y: 0.5 });
  });

  it('nudges by a step with the arrow keys, a larger step with Shift, and ignores other keys', () => {
    const start = { x: 0.5, y: 0.5 };
    expect(nudge('MENTION', start, 'ArrowRight')).toEqual({ x: 0.5 + NUDGE_STEP, y: 0.5 });
    expect(nudge('MENTION', start, 'ArrowLeft')).toEqual({ x: 0.5 - NUDGE_STEP, y: 0.5 });
    expect(nudge('MENTION', start, 'ArrowUp')).toEqual({ x: 0.5, y: 0.5 - NUDGE_STEP });
    expect(nudge('MENTION', start, 'ArrowDown', true)).toEqual({ x: 0.5, y: 0.5 + NUDGE_LARGE });
    expect(nudge('MENTION', start, 'a')).toBeNull();
    expect(nudge('MENTION', start, 'Enter')).toBeNull();
  });

  it('stops nudging at the safe area, and Home/End/PageUp/PageDown jump to its edges', () => {
    const area = SAFE_AREAS.POLL;
    expect(nudge('POLL', { x: area.maxX, y: 0.5 }, 'ArrowRight', true)).toEqual({
      x: area.maxX,
      y: 0.5,
    });
    expect(nudge('POLL', { x: 0.5, y: 0.5 }, 'Home')).toEqual({ x: area.minX, y: 0.5 });
    expect(nudge('POLL', { x: 0.5, y: 0.5 }, 'End')).toEqual({ x: area.maxX, y: 0.5 });
    expect(nudge('POLL', { x: 0.5, y: 0.5 }, 'PageUp')).toEqual({ x: 0.5, y: area.minY });
    expect(nudge('POLL', { x: 0.5, y: 0.5 }, 'PageDown')).toEqual({ x: 0.5, y: area.maxY });
  });

  it('maps a pointer to a frame fraction, clamped, and survives a zero-size frame', () => {
    const frame = { left: 100, top: 50, width: 200, height: 400 };
    expect(positionFromPointer('MENTION', 150, 250, frame)).toEqual({ x: 0.25, y: 0.5 });
    expect(positionFromPointer('MENTION', 0, 0, frame)).toEqual({
      x: SAFE_AREAS.MENTION.minX,
      y: SAFE_AREAS.MENTION.minY,
    });
    expect(positionFromPointer('POLL', 10, 10, { left: 0, top: 0, width: 0, height: 0 })).toEqual(
      defaultPosition('POLL', 0),
    );
  });

  it('announces whole percentages', () => {
    expect(positionPercent({ x: 0.126, y: 0.5 })).toEqual({ x: 13, y: 50 });
  });

  it('labels placed stickers for the preview: the handle, and the poll by its question', () => {
    const placed = placeStickers([{ userId: 'u1', handle: 'asha', name: 'Asha' }], {
      question: ' Tea? ',
      options: ['Yes', 'No'],
    });
    expect(placed.map((sticker) => [sticker.key, sticker.label])).toEqual([
      [mentionKey('u1'), '@asha'],
      [POLL_KEY, 'Tea?'],
    ]);
  });
});
