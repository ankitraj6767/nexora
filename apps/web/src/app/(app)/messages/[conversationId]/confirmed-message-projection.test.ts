import { expect, it } from 'vitest';
import type { MessageView } from '@/lib/types';
import { exactConfirmedText, visibleConfirmedTexts } from './confirmed-message-projection';

const conversationId = '11111111-1111-4111-8111-111111111111';
const viewerId = '22222222-2222-4222-8222-222222222222';
const clientId = '33333333-3333-4333-8333-333333333333';
const id = '44444444-4444-4444-8444-444444444444';
const other = '55555555-5555-4555-8555-555555555555';
const options = { expectedViewerId: viewerId, clientId };
const message: MessageView = {
  id,
  conversationId,
  senderId: viewerId,
  clientId,
  kind: 'TEXT',
  body: 'Exact confirmed text',
  media: [],
  deletedForEveryone: false,
  editedFlag: false,
  pendingReview: false,
  reactionCount: 0,
  readBy: [],
  sentAt: '2026-12-25T12:00:00Z',
};

it('accepts only the exact own plain text receipt and strips unrelated message metadata', () => {
  expect(
    exactConfirmedText(
      { ...message, readBy: [other], senderDisplayName: 'Private profile' },
      conversationId,
      'Exact confirmed text',
      options,
    ),
  ).toEqual({
    id,
    conversationId,
    senderId: viewerId,
    clientId,
    body: message.body,
    sentAt: message.sentAt,
  });
});
it.each([
  null,
  { ...message, senderId: other },
  { ...message, conversationId: other },
  { ...message, clientId: other },
  { ...message, body: 'changed' },
  { ...message, kind: 'IMAGE' as const },
  { ...message, deletedForEveryone: true },
  { ...message, editedFlag: true },
  { ...message, pendingReview: true },
  { ...message, replyToMessageId: other },
  { ...message, sentAt: 'bad' },
])('never projects malformed, hidden, wrong-owner or nontext receipt %j', (bad) => {
  expect(exactConfirmedText(bad, conversationId, 'Exact confirmed text', options)).toBeNull();
});
it('no duplicate or stale row survives an authoritative history or owner change (including tombstones)', () => {
  const receipt = exactConfirmedText(message, conversationId, 'Exact confirmed text', options);
  if (!receipt) throw new Error('Fixture confirmation missing');
  const rows = [{ receipt, base: 'empty' }];
  const scope = {
    viewerId,
    conversationId,
    ownerCurrent: true,
    enabled: true,
    source: 'empty',
    sourceIds: [] as string[],
  };
  expect(visibleConfirmedTexts(rows, scope)).toEqual(rows);
  expect(visibleConfirmedTexts(rows, { ...scope, sourceIds: [id] })).toEqual([]);
  expect(visibleConfirmedTexts(rows, { ...scope, source: 'new-authorized-history' })).toEqual([]);
  expect(visibleConfirmedTexts(rows, { ...scope, ownerCurrent: false })).toEqual([]);
  expect(visibleConfirmedTexts(rows, { ...scope, enabled: false })).toEqual([]);
  expect(visibleConfirmedTexts(rows, { ...scope, viewerId: other })).toEqual([]);
  expect(visibleConfirmedTexts(rows, { ...scope, conversationId: other })).toEqual([]);
});
