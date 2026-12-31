package com.nexora.feed.domain;

import com.fasterxml.jackson.databind.json.JsonMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.nexora.feed.api.RankedHomePage.Continuation;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.stream.IntStream;

import static org.assertj.core.api.Assertions.assertThat;

class RankedHomeSessionStateTest {
    private static final Instant NOW = Instant.parse("2026-12-31T00:00:00Z");

    @Test void worstCaseThreeFullLimitOneSessionsFitBoundAndRoundTrip() throws Exception {
        List<RankedHomeSessionState.Session> sessions = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            List<UUID> ids = IntStream.range(0, 800).mapToObj(n -> new UUID(0, n + 1)).toList();
            List<Integer> positions = IntStream.range(0, 800).boxed().toList();
            var snapshot = new RankedHomePlan.Snapshot(ids, positions, false);
            var progress = new RankedHomePlan.Progress(800, 800, positions, List.of(), 1, RankingVariant.CONTROL);
            List<RankedHomeSessionState.PagePlan> pages = new ArrayList<>();
            for (int n = 0; n < 800; n++) {
                String token = n == 0 ? null : token(i, n);
                String next = n == 799 ? null : token(i, n + 1);
                pages.add(new RankedHomeSessionState.PagePlan(token, List.of(n), next, 1,
                        RankingVariant.CONTROL, next == null ? Continuation.EXHAUSTED : Continuation.MORE));
            }
            sessions.add(new RankedHomeSessionState.Session(new UUID(0, i + 1), NOW,
                    NOW.plus(RankedHomeSessionState.LIFETIME), NOW.plusSeconds(1), 1,
                    snapshot, progress, null, pages));
        }
        var state = new RankedHomeSessionState(RankedHomeSessionState.FORMAT, sessions);
        var mapper = JsonMapper.builder().addModule(new JavaTimeModule()).build();
        byte[] encoded = mapper.writeValueAsBytes(state);
        assertThat(encoded.length).isLessThan(512 * 1024);
        assertThat(mapper.readValue(encoded, RankedHomeSessionState.class)).isEqualTo(state);
        var productionMapper = new com.nexora.platform.PlatformConfiguration().nexoraObjectMapper();
        byte[] productionEncoded = productionMapper.writeValueAsBytes(state);
        assertThat(productionEncoded.length).isLessThan(512 * 1024);
        assertThat(productionMapper.readValue(productionEncoded, RankedHomeSessionState.class)).isEqualTo(state);
        System.out.println("Ranked HOME worst-case synthetic state bytes: " + encoded.length
                + "; production mapper: " + productionEncoded.length);
    }

    private static String token(int session, int page) {
        return String.format(java.util.Locale.ROOT, "%043d", session * 1000 + page);
    }
}
