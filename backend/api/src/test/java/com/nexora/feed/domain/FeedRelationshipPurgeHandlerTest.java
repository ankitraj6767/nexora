package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.feed.infrastructure.TimelineEntryRepository;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.socialgraph.api.GraphEvents;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

/**
 * The block purge must be symmetric, and the unfollow purge must not be.
 *
 * <h2>Why Mockito here when the rest of this codebase hand-rolls stubs</h2>
 * {@link TimelineEntryRepository} is a Spring Data interface with fourteen methods. A hand-written stub would
 * be a hundred lines of {@code throw new UnsupportedOperationException()} to observe two calls, and it would
 * need editing every time the repository grows. The thing under test here is *which calls are made with which
 * arguments*, which is precisely what a verifying mock is for. Mockito ships with
 * {@code spring-boot-starter-test} and needs no new dependency.
 */
class FeedRelationshipPurgeHandlerTest {

    private static final UUID BLOCKER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID BLOCKED = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final Instant NOW = Instant.parse("2026-08-30T12:00:00Z");

    private final ObjectMapper objectMapper = new ObjectMapper().findAndRegisterModules();
    private final TimelineEntryRepository timeline = Mockito.mock(TimelineEntryRepository.class);
    private final FeedRelationshipPurgeHandler handler = new FeedRelationshipPurgeHandler(timeline);

    @Test
    @DisplayName("declares the three event types it consumes")
    void handlesBlockFollowRemovedAndFriendshipRemoved() {
        // The drain worker indexes handlers by this set. A type missing here is a handler that never runs,
        // and the worker reports the event as having no consumer rather than as an error. That is exactly how
        // FriendshipRemoved came to be published by the block cascade and consumed by nothing at all, while
        // this class's own javadoc claimed it "is handled on its own".
        assertThat(handler.handles())
                .containsExactlyInAnyOrder(
                        GraphEvents.UserBlocked.TYPE,
                        GraphEvents.FollowRemoved.TYPE,
                        GraphEvents.FriendshipRemoved.TYPE);
    }

    @Test
    @DisplayName("a block purges both timelines, not just the blocker's")
    void blockPurgesSymmetrically() {
        // The assertion this whole class exists for. PRIVACY_MODEL.md §4.1: A sees nothing authored by B and
        // B sees nothing authored by A. A handler that purged one direction would leave the blocked account
        // still seeing the blocker's posts — visible to exactly the person who must not be able to tell that
        // anything happened.
        GraphEvents.UserBlocked event = new GraphEvents.UserBlocked(
                UUID.randomUUID(), BLOCKER, BLOCKED, NOW);

        handler.handle(outboxFor(event), payloadOf(event));

        verify(timeline).deleteByViewerAndAuthor(BLOCKER, BLOCKED);
        verify(timeline).deleteByViewerAndAuthor(BLOCKED, BLOCKER);
        Mockito.verifyNoMoreInteractions(timeline);
    }

    @Test
    @DisplayName("an unfollow purges one direction only")
    void unfollowPurgesOneDirection() {
        // Asymmetric on purpose: A no longer wants B's posts, but B's timeline never contained A's posts by
        // virtue of A following B. Purging both would silently empty an uninvolved person's feed.
        GraphEvents.FollowRemoved event = new GraphEvents.FollowRemoved(
                UUID.randomUUID(), BLOCKER, BLOCKED, false, false, NOW);

        handler.handle(outboxFor(event), payloadOf(event));

        verify(timeline).deleteByViewerAndAuthorAndSource(
                BLOCKER, BLOCKED, TimelineEntryEntity.Source.FOLLOW);
        verify(timeline, never()).deleteByViewerAndAuthorAndSource(
                eq(BLOCKED), eq(BLOCKER), any());
    }

    @Test
    @DisplayName("an unfollow removes only the rows the follow edge put there")
    void unfollowIsScopedToFollowSourcedRows() {
        // The over-reach this replaced. The handler called the unscoped delete, which removes every row by that
        // author regardless of how it reached the timeline — so unfollowing somebody also stripped their posts
        // that had arrived through a shared community, or through a page the viewer still follows. Those are
        // memberships the viewer did not touch, and the symptom is a community timeline quietly missing one
        // member's posts with no action that explains it.
        //
        // TimelineEntryEntity.Source's own javadoc already specified this behaviour — "the purge path removes
        // rows by source when a relationship ends" — while the purge path did not do it.
        GraphEvents.FollowRemoved event = new GraphEvents.FollowRemoved(
                UUID.randomUUID(), BLOCKER, BLOCKED, false, false, NOW);

        handler.handle(outboxFor(event), payloadOf(event));

        verify(timeline, never()).deleteByViewerAndAuthor(any(), any());
        verify(timeline).deleteByViewerAndAuthorAndSource(
                BLOCKER, BLOCKED, TimelineEntryEntity.Source.FOLLOW);
    }

    @Test
    @DisplayName("a block still removes every source, because a block severs every path")
    void blockRemainsUnscoped() {
        // The counterpart. Scoping a block would leave a blocked account's posts in the blocker's timeline
        // whenever they had arrived through a community — which is precisely the disclosure PRIVACY_MODEL.md
        // §4.1 rules out. The two paths differ deliberately and this pins the difference.
        GraphEvents.UserBlocked event = new GraphEvents.UserBlocked(
                UUID.randomUUID(), BLOCKER, BLOCKED, NOW);

        handler.handle(outboxFor(event), payloadOf(event));

        verify(timeline, never()).deleteByViewerAndAuthorAndSource(any(), any(), any());
    }

    @Test
    @DisplayName("an unfriend purges both timelines, because one friendship fanned out both ways")
    void unfriendPurgesSymmetrically() {
        GraphEvents.FriendshipRemoved event = new GraphEvents.FriendshipRemoved(
                UUID.randomUUID(), BLOCKER, BLOCKED, false, NOW);

        handler.handle(outboxFor(event), payloadOf(event));

        verify(timeline).deleteByViewerAndAuthorAndSource(
                BLOCKER, BLOCKED, TimelineEntryEntity.Source.FRIEND);
        verify(timeline).deleteByViewerAndAuthorAndSource(
                BLOCKED, BLOCKER, TimelineEntryEntity.Source.FRIEND);
        Mockito.verifyNoMoreInteractions(timeline);
    }

    @Test
    @DisplayName("an unfriend leaves the rows a surviving follow edge put there")
    void unfriendIsScopedToFriendSourcedRows() {
        // The pair that makes the scoping load-bearing rather than tidy: two accounts can be friends *and*
        // follow each other. Unfriending ends one edge and leaves the other, so an unscoped delete would strip
        // posts the surviving follow is still entitled to deliver — and the ones already published would not
        // come back on the next fan-out.
        GraphEvents.FriendshipRemoved event = new GraphEvents.FriendshipRemoved(
                UUID.randomUUID(), BLOCKER, BLOCKED, false, NOW);

        handler.handle(outboxFor(event), payloadOf(event));

        verify(timeline, never()).deleteByViewerAndAuthor(any(), any());
    }

    @Test
    @DisplayName("a cascaded unfriend still purges, rather than trusting the block event to have arrived")
    void cascadedUnfriendStillPurges() {
        // Deliberately not an optimisation. The block cascade publishes UserBlocked *and*
        // FriendshipRemoved(cascaded=true), and purgeBlock's unscoped delete is a superset of this work — so
        // skipping here would usually be free. It is not skipped because the two are separate outbox rows with
        // separate attempt counters: UserBlocked can exhaust its retries into platform_dead_letter_event while
        // this one drains cleanly. A conditional skip would then leave the timeline of somebody who has just
        // blocked a harasser untouched, by way of a branch that read like a saving.
        GraphEvents.FriendshipRemoved event = new GraphEvents.FriendshipRemoved(
                UUID.randomUUID(), BLOCKER, BLOCKED, true, NOW);

        handler.handle(outboxFor(event), payloadOf(event));

        verify(timeline).deleteByViewerAndAuthorAndSource(
                BLOCKER, BLOCKED, TimelineEntryEntity.Source.FRIEND);
        verify(timeline).deleteByViewerAndAuthorAndSource(
                BLOCKED, BLOCKER, TimelineEntryEntity.Source.FRIEND);
    }

    @Test
    @DisplayName("a malformed unfriend payload is skipped rather than retried forever")
    void malformedUnfriendPayloadIsSkipped() {
        JsonNode payload = objectMapper.createObjectNode().put("removedBy", BLOCKER.toString());
        OutboxEvent event = new OutboxEvent(
                UUID.randomUUID(), "friendship", BLOCKER, GraphEvents.FriendshipRemoved.TYPE, 1,
                payload.toString(), BLOCKER, "test", NOW);

        handler.handle(event, payload);

        verifyNoInteractions(timeline);
    }

    @Test
    @DisplayName("a pending follow removal does no work")
    void pendingFollowRemovalSkipsTheDelete() {
        // A pending edge grants nothing, so no post was ever fanned out because of it. Skipping saves a
        // statement on every rejected follow request, which for an approval-required account is most of them.
        GraphEvents.FollowRemoved event = new GraphEvents.FollowRemoved(
                UUID.randomUUID(), BLOCKER, BLOCKED, true, false, NOW);

        handler.handle(outboxFor(event), payloadOf(event));

        verifyNoInteractions(timeline);
    }

    @Test
    @DisplayName("a malformed payload is skipped rather than retried forever")
    void malformedPayloadIsSkipped() {
        // Returning normally lets the drain worker publish the row. Throwing would burn five attempts on
        // something that cannot become well-formed, and would hold up every other handler for the event.
        JsonNode payload = objectMapper.createObjectNode().put("blockerId", "not-a-uuid");
        OutboxEvent event = new OutboxEvent(
                UUID.randomUUID(), "block", BLOCKER, GraphEvents.UserBlocked.TYPE, 1,
                payload.toString(), BLOCKER, "test", NOW);

        handler.handle(event, payload);

        verify(timeline, never()).deleteByViewerAndAuthor(any(), any());
    }

    // ------------------------------------------------------------------ fixtures

    private JsonNode payloadOf(DomainEvent event) {
        return objectMapper.valueToTree(event);
    }

    private OutboxEvent outboxFor(DomainEvent event) {
        return new OutboxEvent(
                event.eventId(),
                event.aggregateType(),
                event.aggregateId(),
                event.eventType(),
                1,
                payloadOf(event).toString(),
                event.actorId(),
                "test",
                NOW);
    }
}
