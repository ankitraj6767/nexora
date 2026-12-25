import type { CommunityRole, CommunityView, CommunityVisibility } from './types';

/**
 * Community labelling and viewer-state derivation.
 *
 * <h2>Why the visibility copy is written so carefully</h2>
 * These three words are the only explanation a person gets before deciding whether to join, and two of them are
 * routinely described wrongly. "Private" in most products means "you need permission"; here it additionally
 * means the community is *invisible* — a non-member gets the same 404 as a slug that was never registered. And
 * "Restricted" is not a weaker private: the name, description and rules are deliberately public, because hiding
 * them behind a 404 would make the community's own join button undiscoverable.
 *
 * So each label is paired with a sentence saying what a non-member can and cannot see. A one-word label here
 * would be accurate and useless.
 */

export function visibilityLabel(visibility: CommunityVisibility): string {
  switch (visibility) {
    case 'PUBLIC':
      return 'Public';
    case 'RESTRICTED':
      return 'Restricted';
    case 'PRIVATE':
      return 'Private';
    default:
      // A visibility added to the server after this client shipped. A neutral word beats rendering
      // SCREAMING_SNAKE_CASE at a person, and beats guessing which of the three it resembles.
      return 'Limited';
  }
}

/** What a non-member can see, in one sentence. Shown wherever a visibility is shown. */
export function visibilityExplanation(visibility: CommunityVisibility): string {
  switch (visibility) {
    case 'PUBLIC':
      return 'Anyone can find this community, read its posts and see who is in it.';
    case 'RESTRICTED':
      return 'Anyone can find this community and read its rules. Only members can see its members and announcements.';
    case 'PRIVATE':
      return 'Only members can find this community. To everybody else it does not appear to exist.';
    default:
      return 'Some parts of this community are only visible to members.';
  }
}

export function roleLabel(role: CommunityRole | undefined): string | undefined {
  switch (role) {
    case 'OWNER':
      return 'Owner';
    case 'MODERATOR':
      return 'Moderator';
    case 'MEMBER':
      return 'Member';
    default:
      // Not a member. Deliberately undefined rather than "Guest": there is no guest role, and naming one
      // would imply a standing this person does not have.
      return undefined;
  }
}

/** Whether the viewer may use the moderation surfaces. Mirrors `CommunityRole.canModerate()`. */
export function canModerate(community: CommunityView): boolean {
  return community.viewerRole === 'MODERATOR' || community.viewerRole === 'OWNER';
}

/** Whether the viewer may change settings, assign roles or close the community. */
export function canAdminister(community: CommunityView): boolean {
  return community.viewerRole === 'OWNER';
}

/**
 * The five mutually exclusive states a viewer can be in relative to a community.
 *
 * Derived in one place because the combinations are what a join button gets wrong. `viewerRole == null` is not
 * "can join": the viewer may be banned, or may have a request already waiting, and each of those needs different
 * copy and a different control. Ordered by precedence, and the order is the point:
 *
 *   - `banned` first, because a banned person must be told rather than shown a button that fails;
 *   - `member` next, because a member is never offered a join control;
 *   - `pending` before `joinable`, because "waiting" and "ask to join" look identical if this is got wrong;
 *   - `quarantined` before `joinable`, because joining is refused while a community is under review.
 */
export type ViewerStanding = 'banned' | 'member' | 'pending' | 'quarantined' | 'joinable';

export function viewerStanding(community: CommunityView): ViewerStanding {
  if (community.viewerBanned) {
    return 'banned';
  }
  if (community.viewerRole) {
    return 'member';
  }
  if (community.viewerRequestPending) {
    return 'pending';
  }
  if (community.quarantined) {
    return 'quarantined';
  }
  return 'joinable';
}

/**
 * The label for the primary membership control, given the viewer's standing.
 *
 * "Ask to join" versus "Join" is decided by `approvalRequired`, which is a hint rather than a guarantee — the
 * setting can change between this render and the click, and the server's response says what actually happened.
 * Getting the label wrong is cosmetic; getting the *outcome* from the label would be a bug, which is why nothing
 * downstream infers the outcome from this string.
 */
export function membershipActionLabel(community: CommunityView): string | undefined {
  switch (viewerStanding(community)) {
    case 'banned':
    case 'quarantined':
      return undefined;
    case 'member':
      return 'Leave';
    case 'pending':
      return 'Withdraw request';
    case 'joinable':
      return community.approvalRequired ? 'Ask to join' : 'Join';
    default:
      return undefined;
  }
}

/**
 * Member count, phrased.
 *
 * A maintained counter rather than a `COUNT(*)`, which is worth knowing but not worth saying — it is accurate in
 * practice and the alternative phrasing ("about 40 members") would imply an uncertainty the product does not
 * actually have.
 */
export function memberCountLabel(count: number): string {
  return count === 1 ? '1 member' : `${count.toLocaleString()} members`;
}

/** The member invite switch does not remove moderator authority; quarantine halts growth for everyone. */
export function canInviteCommunity(community: CommunityView): boolean {
  return (
    viewerStanding(community) === 'member' &&
    !community.quarantined &&
    (community.memberInviteEnabled === true || canModerate(community))
  );
}
