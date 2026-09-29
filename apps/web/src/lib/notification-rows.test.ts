import { describe, expect, it } from 'vitest';
import { eventDiscussionCopy, eventDiscussionHref } from './notification-rows';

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
