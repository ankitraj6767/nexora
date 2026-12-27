import { expect, it } from 'vitest';
import {
  directPresenceScope,
  exactPresenceScope,
  nativePresenceSignal,
  presenceReceipt,
} from './direct-presence';

const owner = '11111111-1111-4111-8111-111111111111';
const peerId = '22222222-2222-4222-8222-222222222222';
const conversationId = '33333333-3333-4333-8333-333333333333';
const scope = { owner, peerId, conversationId };
const instant = '2026-12-27T10:00:00.123456Z';
const now = Date.parse('2026-12-27T10:01:00Z');
const self = { userId: owner, left: false, admin: false, handle: 'fixture.owner' };
const peer = { userId: peerId, left: false, admin: false, handle: 'fixture.peer' };
const native = {
  id: conversationId,
  type: 'DIRECT',
  readOnly: false,
  ownRole: 'MEMBER',
  participants: [self, peer],
};
it('only exact current direct selected visible active pair, accepted incoming or ordinary native projection', () => {
  expect(directPresenceScope(native, owner, conversationId)).toEqual(scope);
  expect(
    directPresenceScope(
      { ...native, request: { incoming: true, state: 'ACCEPTED' } },
      owner,
      conversationId,
    ),
  ).toEqual(scope);
  expect(exactPresenceScope(scope)).toEqual(scope);
  expect(exactPresenceScope({ ...scope, peerId: owner })).toBeNull();
});
it.each([
  { ...native, type: 'GROUP' },
  { ...native, readOnly: true },
  { ...native, readOnly: undefined },
  { ...native, request: { incoming: true, state: 'PENDING' } },
  { ...native, request: { incoming: true, state: 'DECLINED' } },
  { ...native, request: { incoming: false, state: 'PENDING' } },
  { ...native, participants: [self, { ...peer, left: true }] },
  { ...native, participants: [self, { ...peer, handle: undefined }] },
  { ...native, participants: [self, self] },
  { ...native, participants: [peer] },
  { ...native, participants: [peer, self, self] },
  { ...native, id: 'unrelated' },
])('reject stale or nonvisible selected pair %#', (row) =>
  expect(directPresenceScope(row, owner, conversationId)).toBeNull(),
);
it('online and last active independent, no inferred hidden or offline', () => {
  const receipt = (visible: boolean, online: boolean, lastSeen?: string) =>
    nativePresenceSignal({ [peerId]: { visible, online, lastSeen } }, peerId, now);
  expect(receipt(true, true, instant)).toEqual({ online: true });
  expect(receipt(false, false, instant)).toEqual({ lastSeen: instant });
  expect(receipt(true, false, instant)).toEqual({ lastSeen: instant });
  expect(receipt(false, false)).toBeNull();
  expect(receipt(true, false)).toBeNull();
  expect(receipt(false, true)).toBeUndefined();
});
it.each([
  {},
  { [owner]: { visible: true, online: true } },
  { [peerId]: { visible: true, online: true }, [owner]: { visible: true, online: true } },
  { [peerId]: { visible: 'true', online: true } },
  { [peerId]: { visible: true, online: false, lastSeen: 'bad' } },
  { [peerId]: { visible: false, online: false, lastSeen: '2026-12-27T10:02:00Z' } },
])('malformed or wrong native map cannot become positive presence %#', (value) =>
  expect(nativePresenceSignal(value, peerId, now)).toBeUndefined(),
);
it('browser receipt exact immutable owner/conversation/peer; only validated signal', () => {
  expect(presenceReceipt({ scope, signal: { lastSeen: instant } }, scope, now)).toEqual({
    scope,
    signal: { lastSeen: instant },
  });
  expect(presenceReceipt({ scope, signal: { online: true } }, scope, now)).toEqual({
    scope,
    signal: { online: true },
  });
  expect(presenceReceipt({ scope, signal: null }, scope, now)).toEqual({ scope, signal: null });
  expect(
    presenceReceipt(
      { scope: { ...scope, peerId: conversationId }, signal: { online: true } },
      scope,
      now,
    ),
  ).toBeNull();
  expect(presenceReceipt({ scope, signal: { online: false } }, scope, now)).toBeNull();
});
