import { expect, it } from 'vitest';
import {
  friendRequestProjection,
  isGraphRelationship,
  relationshipActionKey,
} from './graph-relationship';
const confirmed = {
  following: false,
  followedBy: true,
  friends: false,
  closeFriend: false,
  muted: true,
};
it('requires all native personalized booleans before relationship controls can be shown', () => {
  expect(isGraphRelationship(confirmed)).toBe(true);
  expect(isGraphRelationship({ ...confirmed, followPending: true })).toBe(true);
  expect(isGraphRelationship({ ...confirmed, following: true, followPending: true })).toBe(false);
  expect(isGraphRelationship({ ...confirmed, followPending: 'true' })).toBe(false);
  for (const malformed of [
    undefined,
    null,
    {},
    { ...confirmed, following: undefined },
    { ...confirmed, muted: 'false' },
  ])
    expect(isGraphRelationship(malformed)).toBe(false);
});
it('scopes action state to both owner and target, so swapping either remounts local receipts', () => {
  expect(relationshipActionKey('viewer-a', 'target-a')).not.toBe(
    relationshipActionKey('viewer-b', 'target-a'),
  );
  expect(relationshipActionKey('viewer-a', 'target-a')).not.toBe(
    relationshipActionKey('viewer-a', 'target-b'),
  );
});

const outgoing = '0191bedb-95c0-7000-8000-000000000007';
const incoming = '0191bedb-95c0-7000-8000-000000000008';
it('only accepts the additive own pending pair as boolean plus exact UUID or explicit null', () => {
  expect(
    isGraphRelationship({
      ...confirmed,
      friendRequestPending: true,
      outgoingFriendRequestId: outgoing,
    }),
  ).toBe(true);
  expect(
    isGraphRelationship({
      ...confirmed,
      friendRequestPending: false,
      outgoingFriendRequestId: null,
    }),
  ).toBe(true);
  for (const pair of [
    { friendRequestPending: true },
    { outgoingFriendRequestId: outgoing },
    { friendRequestPending: true, outgoingFriendRequestId: null },
    { friendRequestPending: false, outgoingFriendRequestId: outgoing },
    { friendRequestPending: false, outgoingFriendRequestId: undefined },
    { friendRequestPending: 'true', outgoingFriendRequestId: outgoing },
    { friendRequestPending: true, outgoingFriendRequestId: 'not-uuid' },
    { friendRequestPending: true, outgoingFriendRequestId: outgoing, friends: true },
  ]) {
    expect(isGraphRelationship({ ...confirmed, ...pair })).toBe(false);
    expect(
      friendRequestProjection({ ...confirmed, ...pair }, { outgoingFriendRequestId: outgoing }),
    ).toBeNull();
  }
});
it('authoritative own outgoing pair supersedes stale profile IDs, never inventing an inbound request', () => {
  expect(
    friendRequestProjection(
      { ...confirmed, friendRequestPending: true, outgoingFriendRequestId: outgoing },
      { outgoingFriendRequestId: incoming, incomingFriendRequestId: incoming },
    ),
  ).toEqual({ outgoingRequestId: outgoing });
  expect(
    friendRequestProjection(
      { ...confirmed, friendRequestPending: false, outgoingFriendRequestId: null },
      { outgoingFriendRequestId: outgoing },
    ),
  ).toEqual({});
  expect(
    friendRequestProjection(
      { ...confirmed, friendRequestPending: false, outgoingFriendRequestId: null },
      { outgoingFriendRequestId: outgoing, incomingFriendRequestId: incoming },
    ),
  ).toEqual({ incomingRequestId: incoming });
  expect(
    friendRequestProjection(
      { ...confirmed, friends: true, friendRequestPending: false, outgoingFriendRequestId: null },
      { outgoingFriendRequestId: outgoing, incomingFriendRequestId: incoming },
    ),
  ).toEqual({});
});
it('older server fallback requires both fields absent and exact viewer-owned profile IDs', () => {
  expect(friendRequestProjection(confirmed, { outgoingFriendRequestId: outgoing })).toEqual({
    outgoingRequestId: outgoing,
  });
  expect(friendRequestProjection(confirmed, { incomingFriendRequestId: incoming })).toEqual({
    incomingRequestId: incoming,
  });
  expect(
    friendRequestProjection(confirmed, {
      outgoingFriendRequestId: outgoing,
      incomingFriendRequestId: incoming,
    }),
  ).toBeNull();
  expect(friendRequestProjection(confirmed, { outgoingFriendRequestId: 'bad' })).toBeNull();
  expect(friendRequestProjection(null, { outgoingFriendRequestId: outgoing })).toBeNull();
});
