import { describe, expect, it } from 'vitest';
import {
  eventDiscussionCopy,
  eventDiscussionHref,
  storyMentionHref,
  confirmedPageActivityHref,
  confirmedEventTarget,
  exactGroupActors,
  visibleGroupCount,
} from './notification-rows';

describe('EVENT_DISCUSSION rows', () => {
  it('names the event for a single author', () => {
    expect(eventDiscussionCopy('Priya', 'Board game night', 1)).toEqual({
      key: 'notifications.eventDiscussion',
      values: { name: 'Priya', event: 'Board game night' },
    });
    expect(eventDiscussionCopy('Priya', 'Board game night', undefined).key).toBe(
      'notifications.eventDiscussion',
    );
  });

  it('counts the other authors of a grouped row', () => {
    expect(eventDiscussionCopy('Priya', 'Board game night', 5)).toEqual({
      key: 'notifications.eventDiscussionGrouped',
      values: { name: 'Priya', event: 'Board game night', count: 4 },
    });
  });

  it('falls back to generic copy when the event title cannot be read', () => {
    expect(eventDiscussionCopy('Priya', undefined, 3)).toEqual({
      key: 'notifications.category.EVENT_DISCUSSION',
      values: { name: 'Priya' },
    });
    expect(eventDiscussionCopy('Priya', '   ', 1).key).toBe(
      'notifications.category.EVENT_DISCUSSION',
    );
  });

  it('links to the discussion section of the event, and nowhere without an event target', () => {
    expect(eventDiscussionHref('EVENT', 'abc')).toBe('/e/abc#discussion-heading');
    expect(eventDiscussionHref('POST', 'abc')).toBeNull();
    expect(eventDiscussionHref('EVENT', undefined)).toBeNull();
  });
});

describe('story mention links', () => {
  const id = 'a1328c60-b046-4f81-87a8-30ac9fc047bd';

  it('points only to the explicitly named story', () => {
    expect(storyMentionHref('MENTION', 'STORY', id)).toBe(`/stories/view/${id}`);
    const upper = id.toUpperCase();
    expect(storyMentionHref('MENTION', 'STORY', upper)).toBe(`/stories/view/${upper}`);
  });

  it('does not infer a story from another target or category', () => {
    expect(storyMentionHref('MENTION', 'POST', id)).toBeNull();
    expect(storyMentionHref('REACTION', 'STORY', id)).toBeNull();
    expect(storyMentionHref('MENTION', undefined, id)).toBeNull();
  });

  it.each([undefined, '', 'abc', `${id}?extra=1`, `${id}#part`, `${id}/later`])(
    'does not link an absent or malformed target',
    (value) => {
      expect(storyMentionHref('MENTION', 'STORY', value)).toBeNull();
    },
  );
});

describe('exact currently authorized target and grouping', () => {
  const id = '0191bedb-95c0-7000-8000-000000000010';
  const actorId = '0191bedb-95c0-7000-8000-000000000011';
  const otherActor = '0191bedb-95c0-7000-8000-000000000012';
  const targetId = '0191bedb-95c0-7000-8000-000000000013';
  const groupId = '0191bedb-95c0-7000-8000-000000000014';
  const row = {
    id,
    actorId,
    targetId,
    groupId,
    targetType: 'POST',
    category: 'REACTION',
    read: false,
    createdAt: '2026-12-27T00:00:00Z',
  };
  const group = {
    id: groupId,
    targetId,
    targetType: 'POST',
    category: 'REACTION',
    actorCount: 2,
    recentActorIds: [actorId, otherActor],
    lastAt: row.createdAt,
  };
  it('only counts exact complete distinct sample with current visible actors', () => {
    expect(exactGroupActors(row, group)).toEqual([actorId, otherActor]);
    expect(visibleGroupCount(row, group, new Set([actorId, otherActor]))).toBe(2);
    expect(visibleGroupCount(row, group, new Set([actorId]))).toBeUndefined();
  });
  it.each([
    { ...group, actorCount: 15 },
    { ...group, actorCount: 2, recentActorIds: [actorId, actorId] },
    { ...group, category: 'MESSAGE' },
    { ...group, targetType: 'COMMENT' },
    { ...group, targetId: id },
    { ...group, id },
    { ...group, recentActorIds: [otherActor, targetId] },
    { ...group, recentActorIds: [actorId, 'unknown'] },
  ])('withholds incomplete, mismatched or malformed group samples', (candidate) => {
    expect(exactGroupActors(row, candidate)).toEqual([]);
    expect(visibleGroupCount(row, candidate, new Set([actorId, otherActor]))).toBeUndefined();
  });
  it('offers only fresh exact matching event and current managed page targets', () => {
    const eventRow = { ...row, category: 'EVENT_REMINDER', targetType: 'EVENT' };
    const event = {
      id: targetId,
      state: 'CANCELLED',
      title: 'Synthetic event',
    } as import('./types').EventView;
    expect(confirmedEventTarget(eventRow, event)).toBe(true);
    expect(confirmedEventTarget(eventRow, { ...event, id })).toBe(false);
    expect(confirmedEventTarget(eventRow, undefined)).toBe(false);
    const pageRow = { ...row, category: 'PAGE_ACTIVITY', targetType: 'PAGE' };
    const page = {
      id: targetId,
      state: 'PUBLISHED',
      viewerRole: 'ADMIN',
    } as import('./types').PageView;
    expect(confirmedPageActivityHref(pageRow, page)).toBe(`/pages/${targetId}`);
    expect(confirmedPageActivityHref(pageRow, { ...page, viewerRole: undefined })).toBeNull();
    expect(confirmedPageActivityHref(pageRow, { ...page, id })).toBeNull();
    expect(confirmedPageActivityHref(pageRow, undefined)).toBeNull();
  });
});
