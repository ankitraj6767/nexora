package com.nexora.profiles.domain;

import com.nexora.profiles.api.ProfileView.RelationshipLabel;
import com.nexora.socialgraph.api.Relationship;
import com.nexora.socialgraph.api.SocialGraph.PendingFriendRequests;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The priority order behind the profile's primary action button.
 *
 * <h2>What was broken</h2>
 * {@link RelationshipLabel#REQUESTED} was declared and unreachable. The derivation checked friends, mutual
 * follow, follows-out, follows-in, then fell through to {@code NONE} — so a profile the viewer had already
 * friend-requested reported {@code NONE}, a client rendered "Add friend", and pressing it failed as a duplicate
 * against a request the client had no way to see.
 *
 * <p>Every test below fixes one rung of the order. The order is the design: {@code REQUESTED} sits under every
 * settled edge and above the fall-through, and an <em>incoming</em> request does not touch the label at all.
 */
class ProfileRelationshipLabelTest {

    private static final UUID VIEWER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID TARGET = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final UUID REQUEST = UUID.fromString("01998f42-2222-7c02-8bd4-9911aa22bb44");

    private static final PendingFriendRequests OUTGOING = new PendingFriendRequests(REQUEST, null);
    private static final PendingFriendRequests INCOMING = new PendingFriendRequests(null, REQUEST);

    @Test
    @DisplayName("an outstanding outgoing request reports REQUESTED, not NONE")
    void outgoingRequestIsRequested() {
        // The defect, stated as an assertion. Before the fix this returned NONE.
        assertThat(ProfileService.label(edges().build(), false, OUTGOING))
                .isEqualTo(RelationshipLabel.REQUESTED);
    }

    @Test
    @DisplayName("no request and no edges is still NONE")
    void noRelationshipIsNone() {
        assertThat(ProfileService.label(edges().build(), false, PendingFriendRequests.NONE))
                .isEqualTo(RelationshipLabel.NONE);
    }

    @Test
    @DisplayName("an incoming request leaves the label alone")
    void incomingRequestDoesNotChangeTheLabel() {
        // Deliberate. The viewer has taken no action, so there is no state of theirs to report; the button that
        // profile needs is "Accept", driven by incomingFriendRequestId. A seventh enum value would make every
        // client handle a case it can already derive from a non-null id.
        assertThat(ProfileService.label(edges().build(), false, INCOMING))
                .isEqualTo(RelationshipLabel.NONE);
    }

    @Test
    @DisplayName("a friendship outranks a stale pending request")
    void friendsOutranksRequested() {
        // A pending row between two accounts who are already friends is a stale row rather than a state —
        // FriendRequestService.accept settles exactly that case by reporting success. "Requested" on a friend's
        // profile would hide the friendship behind a button that does nothing.
        assertThat(ProfileService.label(edges().friends().build(), false, OUTGOING))
                .isEqualTo(RelationshipLabel.FRIENDS);
    }

    @Test
    @DisplayName("a mutual follow outranks a pending request")
    void mutualOutranksRequested() {
        // Following and friending are separate audiences in this product. The edge that already grants
        // visibility is the more useful label; the outstanding request is still reported, through
        // outgoingFriendRequestId.
        assertThat(ProfileService.label(edges().followsOut().followsIn().build(), false, OUTGOING))
                .isEqualTo(RelationshipLabel.MUTUAL);
    }

    @Test
    @DisplayName("a one-way follow out outranks a pending request")
    void followingOutranksRequested() {
        assertThat(ProfileService.label(edges().followsOut().build(), false, OUTGOING))
                .isEqualTo(RelationshipLabel.FOLLOWING);
    }

    @Test
    @DisplayName("a one-way follow in outranks a pending request")
    void followsYouOutranksRequested() {
        assertThat(ProfileService.label(edges().followsIn().build(), false, OUTGOING))
                .isEqualTo(RelationshipLabel.FOLLOWS_YOU);
    }

    @Test
    @DisplayName("SELF wins over everything, including a request that cannot exist")
    void selfWins() {
        // pendingFriendRequests short-circuits on a self-read, so OUTGOING here is impossible in production.
        // Asserted anyway: SELF is checked first, and a reordering that let a request win would put a
        // "Requested" button on the viewer's own profile.
        assertThat(ProfileService.label(edges().build(), true, OUTGOING))
                .isEqualTo(RelationshipLabel.SELF);
    }

    @Test
    @DisplayName("an anonymous viewer is NONE and never REQUESTED")
    void anonymousIsNone() {
        // Relationship.anonymous has a null viewerId. An anonymous reader has no pending anything, and
        // pendingFriendRequests short-circuits before the query — but the null-viewer branch must still come
        // first, because reading a request id off an anonymous view would attribute one viewer's request to
        // every unauthenticated reader.
        assertThat(ProfileService.label(Relationship.anonymous(TARGET), false, OUTGOING))
                .isEqualTo(RelationshipLabel.NONE);
    }

    // ------------------------------------------------------------------ fixtures

    private static Edges edges() {
        return new Edges();
    }

    /**
     * Builds a {@link Relationship} with only the edges a test cares about.
     *
     * <p>Eleven positional booleans at each call site would make these tests unreadable and would need editing
     * every time the record grows a field, which is the failure mode the record's own batch loader comment warns
     * about on the production side.
     */
    private static final class Edges {
        private boolean friends;
        private boolean followsOut;
        private boolean followsIn;

        Edges friends() {
            this.friends = true;
            return this;
        }

        Edges followsOut() {
            this.followsOut = true;
            return this;
        }

        Edges followsIn() {
            this.followsIn = true;
            return this;
        }

        Relationship build() {
            return new Relationship(
                    VIEWER, TARGET, false, false, followsOut, followsIn, friends,
                    false, false, false, -1);
        }
    }
}
