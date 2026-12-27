import { expect, it } from 'vitest';
import type { MessageView } from '@/lib/types';
import { ownMessageState } from './message-send-state';

const owner = '11111111-1111-4111-8111-111111111111';
const reader = '22222222-2222-4222-8222-222222222222';
const reader2 = '33333333-3333-4333-8333-333333333333';
const message: MessageView = {
  id: '44444444-4444-4444-8444-444444444444',
  conversationId: '55555555-5555-4555-8555-555555555555',
  senderId: owner,
  kind: 'TEXT',
  body: 'synthetic',
  media: [],
  reactionCount: 0,
  readBy: [],
  editedFlag: false,
  deletedForEveryone: false,
  pendingReview: false,
  sentAt: '2026-12-27T00:00:00.123456789Z',
};
it('current own exact history confirms Sent only, independent of hidden delivery admission', () => {
  expect(ownMessageState(message, owner, false)).toEqual({ kind: 'sent' });
  expect(ownMessageState({ ...message, kind: 'DOCUMENT', body: undefined }, owner, false)).toEqual({
    kind: 'sent',
  });
  expect(ownMessageState({ ...message, kind: 'GIF' }, owner, false)).toEqual({ kind: 'sent' });
  expect(ownMessageState(message, reader, false)).toBeNull();
});
it('only counts validated distinct nonself native reads; direct receipt has one recipient', () => {
  expect(ownMessageState({ ...message, readBy: [owner] }, owner, false)).toEqual({ kind: 'sent' });
  expect(ownMessageState({ ...message, readBy: [reader, reader, owner] }, owner, false)).toEqual({
    kind: 'read',
  });
  expect(ownMessageState({ ...message, readBy: [reader, reader2] }, owner, false)).toEqual({
    kind: 'sent',
  });
  expect(
    ownMessageState({ ...message, readBy: [reader, reader2, reader, owner] }, owner, true),
  ).toEqual({ kind: 'read-by', count: 2 });
  expect(ownMessageState({ ...message, readBy: [reader, 'malformed'] }, owner, true)).toEqual({
    kind: 'sent',
  });
});
it.each([
  { deletedForEveryone: true },
  { pendingReview: true },
  { kind: 'SYSTEM' as const },
  { id: 'bad' },
  { conversationId: 'bad' },
  { senderId: 'bad' },
  { sentAt: 'not-an-instant' },
])('no status on unknown/held/unsent/system or malformed native rows %#', (overrides) => {
  expect(ownMessageState({ ...message, ...overrides }, owner, false)).toBeNull();
});
