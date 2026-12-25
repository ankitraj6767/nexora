import { expect, it } from 'vitest';
import { isGraphRelationship, relationshipActionKey } from './graph-relationship';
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
