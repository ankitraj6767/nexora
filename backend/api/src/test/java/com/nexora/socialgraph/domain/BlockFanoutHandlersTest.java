package com.nexora.socialgraph.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.messaging.infrastructure.BlockRealtimeFanout;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.platform.realtime.RealtimeChannel;
import com.nexora.platform.realtime.RealtimeNotice;
import com.nexora.recommendations.domain.RecommendationBlockPurgeHandler;
import com.nexora.recommendations.infrastructure.CandidateRepository;
import com.nexora.socialgraph.api.GraphEvents;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

/** The two {@code UserBlocked} consumers added for the realtime and recommendation surfaces. */
@DisplayName("block fan-out: realtime presence drop and recommendation eviction")
class BlockFanoutHandlersTest {

    private static final UUID BLOCKER = UUID.fromString("01998f40-9c31-7a02-bb14-77de91c4a501");
    private static final UUID BLOCKED = UUID.fromString("01998f41-1111-7c02-8bd4-9911aa22bb33");
    private static final Instant NOW = Instant.parse("2026-09-28T12:00:00Z");

    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();

    private OutboxEvent outboxFor(GraphEvents.UserBlocked event) {
        return new OutboxEvent(event.eventId(), event.aggregateType(), event.aggregateId(), event.eventType(), 1,
                json.valueToTree(event).toString(), event.actorId(), "test", NOW);
    }

    private GraphEvents.UserBlocked blocked() {
        return new GraphEvents.UserBlocked(UUID.randomUUID(), BLOCKER, BLOCKED, NOW);
    }

    @Test
    @DisplayName("realtime: one control notice on each party's presence channel, carrying only the pair")
    void realtimeNoticeOnBothPresenceChannels() {
        RealtimeBus bus = Mockito.mock(RealtimeBus.class);
        BlockRealtimeFanout handler = new BlockRealtimeFanout(bus);
        assertThat(handler.handles()).containsExactly(GraphEvents.UserBlocked.TYPE);

        GraphEvents.UserBlocked event = blocked();
        handler.handle(outboxFor(event), json.valueToTree(event));

        ArgumentCaptor<RealtimeNotice> notices = ArgumentCaptor.forClass(RealtimeNotice.class);
        verify(bus, times(2)).publish(notices.capture());
        assertThat(notices.getAllValues()).extracting(RealtimeNotice::channel).containsExactlyInAnyOrder(
                RealtimeChannel.presence(BLOCKER).name(), RealtimeChannel.presence(BLOCKED).name());
        assertThat(notices.getAllValues()).allSatisfy(notice -> {
            assertThat(notice.type()).isEqualTo(BlockRealtimeFanout.NOTICE_TYPE);
            assertThat(notice.data()).containsOnlyKeys("a", "b")
                    .containsEntry("a", BLOCKER.toString()).containsEntry("b", BLOCKED.toString());
        });
    }

    @Test
    @DisplayName("realtime: a malformed payload publishes nothing")
    void realtimeMalformed() {
        RealtimeBus bus = Mockito.mock(RealtimeBus.class);
        JsonNode payload = json.createObjectNode().put("blockerId", BLOCKER.toString());
        new BlockRealtimeFanout(bus).handle(outboxFor(blocked()), payload);
        verifyNoInteractions(bus);
    }

    @Test
    @DisplayName("recommendations: the pair is evicted from each other's cached sets")
    void recommendationsEvictPair() {
        CandidateRepository candidates = Mockito.mock(CandidateRepository.class);
        RecommendationBlockPurgeHandler handler = new RecommendationBlockPurgeHandler(candidates);
        assertThat(handler.handles()).containsExactly(GraphEvents.UserBlocked.TYPE);

        GraphEvents.UserBlocked event = blocked();
        handler.handle(outboxFor(event), json.valueToTree(event));

        verify(candidates).deletePair(BLOCKER, BLOCKED);
    }

    @Test
    @DisplayName("recommendations: a malformed payload deletes nothing")
    void recommendationsMalformed() {
        CandidateRepository candidates = Mockito.mock(CandidateRepository.class);
        JsonNode payload = json.createObjectNode().put("blockedId", "nope");
        new RecommendationBlockPurgeHandler(candidates).handle(outboxFor(blocked()), payload);
        verifyNoInteractions(candidates);
    }
}
