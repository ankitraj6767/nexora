package com.nexora.moderation.infrastructure;

import com.nexora.platform.id.Uuid7;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;

import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Claim order against real PostgreSQL: an {@code IMMEDIATE} case comes first whatever its score, the generated rank
 * (V1076) matches {@code Escalation.queueRank()}, and the offset page and the keyset page agree row for row.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("moderation: queue claim order (PostgreSQL)")
class ModerationQueueOrderDbTest {

    private static final String QUEUE = "SEV_HIGH";
    private static final Instant NOW = Instant.parse("2026-10-01T12:00:00Z");
    private static final UUID VIEWER = UUID.fromString("00000000-0000-4000-8000-000000000001");
    private static final Set<String> NO_OPT_OUTS = Set.of("__NONE__");

    private JdbcTemplate jdbc;
    private ModerationQueryStore store;
    /** Scopes every read to this test's rows, so it can share a database with other suites. */
    private UUID subject;

    @BeforeEach
    void wire() {
        jdbc = ThrowawayPostgres.jdbc();
        store = new ModerationQueryStore(jdbc);
        subject = UUID.randomUUID();
    }

    private UUID openCase(String escalation, int score, Duration slaIn) {
        UUID id = Uuid7.generate();
        jdbc.update("""
                INSERT INTO moderation_case (id, reason, severity, queue_name, priority_score, escalation_flag,
                                             status, subject_user_id, sla_deadline, created_at)
                VALUES (?, 'HARASSMENT_OR_BULLYING', 4, ?, ?, ?, 'OPEN', ?, ?, ?)
                """, id, QUEUE, score, escalation, subject, Timestamp.from(NOW.plus(slaIn)), Timestamp.from(NOW));
        return id;
    }

    @Test
    @DisplayName("IMMEDIATE is first even at score 0; then score, then the SLA deadline")
    void immediateFirst() {
        UUID ordinaryTop = openCase("NONE", 100, Duration.ofMinutes(5));
        UUID immediate = openCase("IMMEDIATE", 0, Duration.ofHours(2));
        UUID ordinarySoon = openCase("NONE", 40, Duration.ofMinutes(10));
        UUID ordinaryLate = openCase("NONE", 40, Duration.ofHours(3));

        List<UUID> page = store.queuePage(QUEUE, VIEWER, NO_OPT_OUTS, filter(), 0, 10);

        assertThat(page).containsExactly(immediate, ordinaryTop, ordinarySoon, ordinaryLate);
        assertThat(jdbc.queryForObject("SELECT escalation_rank FROM moderation_case WHERE id = ?", Integer.class,
                immediate)).isEqualTo(com.nexora.moderation.domain.CaseEntity.Escalation.IMMEDIATE.queueRank());
        assertThat(jdbc.queryForObject("SELECT escalation_rank FROM moderation_case WHERE id = ?", Integer.class,
                ordinaryTop)).isEqualTo(com.nexora.moderation.domain.CaseEntity.Escalation.NONE.queueRank());
    }

    @Test
    @DisplayName("the keyset pages walk the same order as the offset page, across the rank boundary")
    void keysetMatchesOffset() {
        openCase("NONE", 90, Duration.ofMinutes(30));
        openCase("IMMEDIATE", 10, Duration.ofMinutes(30));
        openCase("IMMEDIATE", 20, Duration.ofMinutes(30));
        openCase("NONE", 90, Duration.ofMinutes(20));
        openCase("NONE", 5, Duration.ofMinutes(1));
        List<UUID> offsetOrder = store.queuePage(QUEUE, VIEWER, NO_OPT_OUTS, filter(), 0, 10);

        // Other suites' rows in the same queue interleave; relative order is what must agree.
        Set<UUID> mine = Set.copyOf(offsetOrder);
        List<UUID> walked = new ArrayList<>();
        ModerationQueryStore.QueueKeyed after = null;
        for (int guard = 0; guard < 1000; guard++) {
            List<ModerationQueryStore.QueueKeyed> rows = store.queueCases(QUEUE, VIEWER, NO_OPT_OUTS, null, after, 2);
            if (rows.isEmpty()) {
                break;
            }
            rows.stream().map(ModerationQueryStore.QueueKeyed::id).filter(mine::contains).forEach(walked::add);
            after = rows.getLast();
        }

        assertThat(walked).containsExactlyElementsOf(offsetOrder);
        assertThat(offsetOrder).hasSize(5);
    }

    private ModerationQueryStore.CaseFilter filter() {
        return new ModerationQueryStore.CaseFilter(null, null, subject, null, null, null, null, null);
    }
}
