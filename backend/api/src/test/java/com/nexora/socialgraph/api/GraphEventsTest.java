package com.nexora.socialgraph.api;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.event.DomainEvent;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The social-graph event contract.
 *
 * <p>Most of this looks like it is testing declarations, and in one sense it is. The reason it earns its place
 * is that these events are consumed by <b>string type name</b> and by <b>JSON field name</b>. Neither is
 * checked by the compiler at the consumer, so a renamed record component is a handler that silently stops
 * finding its payload — and the symptom is a privacy control that quietly does nothing, which is exactly the
 * class of failure this whole task existed to fix.
 */
class GraphEventsTest {

    private static final UUID BLOCKER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID BLOCKED = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final Instant NOW = Instant.parse("2026-08-30T12:00:00Z");

    private final ObjectMapper objectMapper = new ObjectMapper()
            .findAndRegisterModules();

    @Nested
    @DisplayName("type names")
    class TypeNames {

        @Test
        @DisplayName("are module-qualified and distinct")
        void areModuleQualifiedAndDistinct() {
            List<String> types = List.of(
                    GraphEvents.FollowCreated.TYPE,
                    GraphEvents.FollowRemoved.TYPE,
                    GraphEvents.FriendRequestCreated.TYPE,
                    GraphEvents.FriendshipCreated.TYPE,
                    GraphEvents.FriendshipRemoved.TYPE,
                    GraphEvents.UserBlocked.TYPE,
                    GraphEvents.UserUnblocked.TYPE,
                    GraphEvents.FollowRequestApproved.TYPE,
                    GraphEvents.FriendRequestDeclined.TYPE,
                    GraphEvents.FriendRequestCancelled.TYPE,
                    GraphEvents.CloseFriendAdded.TYPE,
                    GraphEvents.CloseFriendRemoved.TYPE,
                    GraphEvents.UserMuted.TYPE,
                    GraphEvents.UserUnmuted.TYPE,
                    GraphEvents.UserRestricted.TYPE,
                    GraphEvents.UserUnrestricted.TYPE);

            assertThat(types).doesNotHaveDuplicates();
            assertThat(types).allSatisfy(type -> assertThat(type).startsWith("socialgraph."));
        }

        @Test
        @DisplayName("match what eventType() returns")
        void constantMatchesAccessor() {
            // If these ever diverge, the outbox stores one string and every handler indexes on the other, so
            // nothing is ever dispatched. There is no error — the drain worker treats an unknown type as
            // "no consumer yet" and marks it published.
            assertThat(blocked().eventType()).isEqualTo(GraphEvents.UserBlocked.TYPE);
            assertThat(unblocked().eventType()).isEqualTo(GraphEvents.UserUnblocked.TYPE);
            assertThat(followRemoved(false, false).eventType())
                    .isEqualTo(GraphEvents.FollowRemoved.TYPE);
            assertThat(friendshipRemoved().eventType())
                    .isEqualTo(GraphEvents.FriendshipRemoved.TYPE);
        }
    }

    @Nested
    @DisplayName("the block event")
    class BlockEvent {

        @Test
        @DisplayName("names both parties, because every consumer acts symmetrically")
        void carriesBothParties() {
            // PRIVACY_MODEL.md §4.1 requires symmetry on feed, notifications, search and recommendations. A
            // payload with only the blocker would force each consumer to read socialgraph_block to find the
            // other half, putting a query against another module's table in every consumer.
            JsonNode payload = serialise(blocked());

            assertThat(payload.get("blockerId").asText()).isEqualTo(BLOCKER.toString());
            assertThat(payload.get("blockedId").asText()).isEqualTo(BLOCKED.toString());
        }

        @Test
        @DisplayName("carries no reason, report reference or free text")
        void carriesNothingThatCouldSurfaceTheBlock() {
            // A block is silent: "B is never told a block exists". A payload field explaining why would be
            // the one route by which a consumer could surface it.
            //
            // Asserted as an absence rather than an exact field set, because the exact set depends on how
            // Jackson treats DomainEvent's default accessors — which is a detail of the serialiser, whereas
            // "no free text travels with a block" is the property that matters.
            JsonNode payload = serialise(blocked());

            List<String> forbidden = List.of(
                    "reason", "reasonText", "note", "comment", "detail", "message",
                    "reportId", "caseId", "handle", "displayName");

            assertThat(forbidden).allSatisfy(field -> assertThat(payload.has(field))
                    .as("UserBlocked must not carry '%s'", field)
                    .isFalse());

            // The whole fact: the pair and when.
            assertThat(payload.has("blockerId")).isTrue();
            assertThat(payload.has("blockedId")).isTrue();
            assertThat(payload.has("occurredAt")).isTrue();
        }

        @Test
        @DisplayName("attributes the action to the blocker and aggregates on them")
        void attribution() {
            // Aggregating on the blocker groups one user's blocks together in the outbox, which matters when
            // somebody being harassed blocks twenty accounts in a minute.
            assertThat(blocked().actorId()).isEqualTo(BLOCKER);
            assertThat(blocked().aggregateId()).isEqualTo(BLOCKER);
            assertThat(blocked().aggregateType()).isEqualTo("block");
        }
    }

    @Nested
    @DisplayName("the follow-removed event")
    class FollowRemovedEvent {

        @Test
        @DisplayName("distinguishes a cascaded removal from a deliberate unfollow")
        void cascadedFlagIsPresent() {
            // Load-bearing: a consumer must not record a follow-churn cycle for an edge the user never chose
            // to drop, and must not treat a block's side effects as a preference signal.
            assertThat(serialise(followRemoved(false, true)).get("cascaded").asBoolean()).isTrue();
            assertThat(serialise(followRemoved(false, false)).get("cascaded").asBoolean()).isFalse();
        }

        @Test
        @DisplayName("reports whether the edge had ever been approved")
        void pendingFlagIsPresent() {
            // A pending edge granted nothing, so nothing was ever fanned out on its account and the consumer
            // can skip a statement entirely.
            assertThat(serialise(followRemoved(true, false)).get("pendingApproval").asBoolean()).isTrue();
        }
    }

    // ------------------------------------------------------------------ fixtures

    private JsonNode serialise(DomainEvent event) {
        // Round-tripped through Jackson exactly as DomainEventPublisher does, so the field names asserted
        // here are the ones a handler will actually read out of the outbox payload.
        return objectMapper.valueToTree(event);
    }

    private static GraphEvents.UserBlocked blocked() {
        return new GraphEvents.UserBlocked(UUID.randomUUID(), BLOCKER, BLOCKED, NOW);
    }

    private static GraphEvents.UserUnblocked unblocked() {
        return new GraphEvents.UserUnblocked(UUID.randomUUID(), BLOCKER, BLOCKED, NOW);
    }

    private static GraphEvents.FollowRemoved followRemoved(boolean pending, boolean cascaded) {
        return new GraphEvents.FollowRemoved(
                UUID.randomUUID(), BLOCKER, BLOCKED, pending, cascaded, NOW);
    }

    private static GraphEvents.FriendshipRemoved friendshipRemoved() {
        return new GraphEvents.FriendshipRemoved(UUID.randomUUID(), BLOCKER, BLOCKED, true, NOW);
    }
}
