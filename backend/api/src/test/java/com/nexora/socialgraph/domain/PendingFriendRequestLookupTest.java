package com.nexora.socialgraph.domain;

import com.nexora.socialgraph.api.SocialGraph.PendingFriendRequests;
import com.nexora.socialgraph.infrastructure.BlockRepository;
import com.nexora.socialgraph.infrastructure.CloseFriendRepository;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.FriendRequestRepository;
import com.nexora.socialgraph.infrastructure.FriendshipRepository;
import com.nexora.socialgraph.infrastructure.MuteRepository;
import com.nexora.socialgraph.infrastructure.RestrictRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * {@code pendingFriendRequests} sorts one query's rows by direction, and skips the query when it cannot matter.
 *
 * <h2>Why the direction sorting is worth a test</h2>
 * The query is symmetric — it matches a pending row whichever way round the pair was sent — so the only thing
 * deciding whether a row is "outgoing" or "incoming" is a comparison in application code. Getting it backwards
 * would label a profile {@code REQUESTED} for somebody who had requested <em>the viewer</em>, and hand the
 * cancel button a request id the viewer is not the requester of. Both would look like working features.
 */
class PendingFriendRequestLookupTest {

    private static final UUID VIEWER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID TARGET = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final UUID OUT_ID = UUID.fromString("01998f42-2222-7c02-8bd4-9911aa22bb44");
    private static final UUID IN_ID = UUID.fromString("01998f43-3333-7c02-8bd4-9911aa22bb55");
    private static final Instant NOW = Instant.parse("2026-09-19T12:00:00Z");

    private final FriendRequestRepository requests = Mockito.mock(FriendRequestRepository.class);
    private final SocialGraphService graph = new SocialGraphService(
            Mockito.mock(BlockRepository.class),
            Mockito.mock(FollowRepository.class),
            Mockito.mock(FriendshipRepository.class),
            Mockito.mock(CloseFriendRepository.class),
            Mockito.mock(RestrictRepository.class),
            Mockito.mock(MuteRepository.class),
            requests,
            Clock.fixed(NOW, ZoneOffset.UTC),
            Mockito.mock(com.nexora.socialgraph.infrastructure.GraphCounterStore.class));

    @Test
    @DisplayName("a request the viewer sent is the outgoing half")
    void viewerAsRequesterIsOutgoing() {
        when(requests.findPendingBetween(VIEWER, TARGET))
                .thenReturn(List.of(request(OUT_ID, VIEWER, TARGET)));

        PendingFriendRequests pending = graph.pendingFriendRequests(VIEWER, TARGET);

        assertThat(pending.outgoingId()).isEqualTo(OUT_ID);
        assertThat(pending.incomingId()).isNull();
        assertThat(pending.hasOutgoing()).isTrue();
    }

    @Test
    @DisplayName("a request the target sent is the incoming half")
    void targetAsRequesterIsIncoming() {
        when(requests.findPendingBetween(VIEWER, TARGET))
                .thenReturn(List.of(request(IN_ID, TARGET, VIEWER)));

        PendingFriendRequests pending = graph.pendingFriendRequests(VIEWER, TARGET);

        assertThat(pending.incomingId()).isEqualTo(IN_ID);
        assertThat(pending.outgoingId()).isNull();
        assertThat(pending.hasOutgoing()).isFalse();
    }

    @Test
    @DisplayName("both directions are kept apart when both rows exist")
    void bothDirectionsAreSeparated() {
        // Transient in production — the reciprocal branch of send() completes the friendship rather than leaving
        // two pending rows — but the partial unique index is per direction, so the pair is representable and the
        // sorting must not collapse it.
        when(requests.findPendingBetween(VIEWER, TARGET)).thenReturn(List.of(
                request(OUT_ID, VIEWER, TARGET),
                request(IN_ID, TARGET, VIEWER)));

        PendingFriendRequests pending = graph.pendingFriendRequests(VIEWER, TARGET);

        assertThat(pending.outgoingId()).isEqualTo(OUT_ID);
        assertThat(pending.incomingId()).isEqualTo(IN_ID);
    }

    @Test
    @DisplayName("no rows yields the shared NONE instance, not a pair of nulls")
    void noRowsYieldsNone() {
        when(requests.findPendingBetween(VIEWER, TARGET)).thenReturn(List.of());

        assertThat(graph.pendingFriendRequests(VIEWER, TARGET)).isSameAs(PendingFriendRequests.NONE);
    }

    @Test
    @DisplayName("an anonymous viewer costs no query")
    void anonymousViewerSkipsTheQuery() {
        // A large share of profile reads. An anonymous reader cannot have sent a request, so the cheapest correct
        // answer is to not ask.
        assertThat(graph.pendingFriendRequests(null, TARGET)).isSameAs(PendingFriendRequests.NONE);
        verifyNoInteractions(requests);
    }

    @Test
    @DisplayName("a self-read costs no query")
    void selfReadSkipsTheQuery() {
        assertThat(graph.pendingFriendRequests(VIEWER, VIEWER)).isSameAs(PendingFriendRequests.NONE);
        verifyNoInteractions(requests);
    }

    @Test
    @DisplayName("exactly one query is issued for the real case")
    void oneQueryForBothDirections() {
        // The budget ProfileService.view is held to: the gate, the relationship, the settings, the profile row,
        // the counts and now this, each once. Asking per direction would have made this two.
        when(requests.findPendingBetween(VIEWER, TARGET)).thenReturn(List.of());

        graph.pendingFriendRequests(VIEWER, TARGET);

        Mockito.verify(requests).findPendingBetween(VIEWER, TARGET);
        Mockito.verify(requests, Mockito.never()).findPending(any(), any());
        Mockito.verifyNoMoreInteractions(requests);
    }

    // ------------------------------------------------------------------ fixtures

    private static FriendRequestEntity request(UUID id, UUID requesterId, UUID addresseeId) {
        return new FriendRequestEntity(id, requesterId, addresseeId, null, NOW);
    }
}
