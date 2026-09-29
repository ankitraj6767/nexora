package com.nexora.search.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.transaction.CannotCreateTransactionException;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("search: in-memory health indicator")
class SearchHealthTest {

    /** A clock the test moves by hand. */
    private static final class MovableClock extends Clock {
        private Instant now = Instant.parse("2026-09-01T10:00:00Z");

        void advance(Duration by) {
            now = now.plus(by);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }

    private final MovableClock clock = new MovableClock();
    private final SearchHealth health = new SearchHealth(clock);

    @Test
    @DisplayName("healthy with no observations and below the failure floor")
    void floor() {
        assertThat(health.degraded()).isFalse();
        health.recordFailure();
        health.recordFailure();
        assertThat(health.degraded()).isFalse();
    }

    @Test
    @DisplayName("degraded once failures reach the floor and are at least half the window")
    void degraded() {
        health.recordFailure();
        health.recordFailure();
        health.recordFailure();
        health.recordSuccess();
        assertThat(health.degraded()).isTrue();
    }

    @Test
    @DisplayName("not degraded when successes outnumber failures")
    void ratio() {
        for (int i = 0; i < 3; i++) {
            health.recordFailure();
        }
        for (int i = 0; i < 4; i++) {
            health.recordSuccess();
        }
        assertThat(health.degraded()).isFalse();
    }

    @Test
    @DisplayName("recovers on its own once the failures age out of the window")
    void agesOut() {
        for (int i = 0; i < 5; i++) {
            health.recordFailure();
        }
        assertThat(health.degraded()).isTrue();

        clock.advance(SearchHealth.WINDOW.plusSeconds(10));
        assertThat(health.degraded()).isFalse();

        // And a bucket reused a window later starts from zero rather than adding to stale counts.
        health.recordFailure();
        assertThat(health.degraded()).isFalse();
    }

    @Test
    @DisplayName("failures spread across the window still count")
    void spread() {
        health.recordFailure();
        clock.advance(Duration.ofSeconds(20));
        health.recordFailure();
        clock.advance(Duration.ofSeconds(20));
        health.recordFailure();
        assertThat(health.degraded()).isTrue();
    }

    @Test
    @DisplayName("only the database being unavailable counts as a search failure")
    void classification() {
        assertThat(SearchHealth.isInfrastructureFailure(new DataAccessResourceFailureException("down"))).isTrue();
        assertThat(SearchHealth.isInfrastructureFailure(new QueryTimeoutException("slow"))).isTrue();
        assertThat(SearchHealth.isInfrastructureFailure(new CannotCreateTransactionException("pool"))).isTrue();
        assertThat(SearchHealth.isInfrastructureFailure(
                new IllegalStateException("wrapped", new java.sql.SQLTransientConnectionException("x")))).isTrue();
        assertThat(SearchHealth.isInfrastructureFailure(new DataIntegrityViolationException("dup"))).isFalse();
        assertThat(SearchHealth.isInfrastructureFailure(new IllegalArgumentException("bug"))).isFalse();
    }
}
