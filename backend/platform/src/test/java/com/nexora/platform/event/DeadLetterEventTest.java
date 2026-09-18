package com.nexora.platform.event;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Resolution semantics, which are the difference between a work queue and a number that only grows.
 */
class DeadLetterEventTest {

    private static final Instant CREATED = Instant.parse("2026-09-18T09:00:00Z");
    private static final Instant RESOLVED = Instant.parse("2026-09-18T11:30:00Z");

    private static DeadLetterEvent entry() {
        return new DeadLetterEvent(
                UUID.randomUUID(),
                UUID.randomUUID(),
                "FeedFanoutHandler",
                "posts.PostCreated",
                "Post",
                UUID.randomUUID(),
                "{}",
                "FeedFanoutHandler: NullPointerException",
                (short) 5,
                CREATED);
    }

    @Test
    @DisplayName("a new entry is unresolved and carries no resolution fields")
    void aNewEntryIsUnresolved() {
        DeadLetterEvent entry = entry();

        assertThat(entry.isResolved()).isFalse();
        // Asserted together because V1023's CHECK constraint requires exactly this: an unresolved row has all
        // three resolution columns null, so the predicate and the fields can never disagree.
        assertThat(entry.getResolvedAt()).isNull();
        assertThat(entry.getResolvedBy()).isNull();
        assertThat(entry.getResolutionNote()).isNull();
    }

    @Test
    @DisplayName("resolving records who, when and what")
    void resolvingRecordsTheActor() {
        DeadLetterEvent entry = entry();
        UUID operator = UUID.randomUUID();

        entry.resolve(operator, "Handler fixed in #482; replayed from the outbox row.", RESOLVED);

        assertThat(entry.isResolved()).isTrue();
        assertThat(entry.getResolvedBy()).isEqualTo(operator);
        assertThat(entry.getResolvedAt()).isEqualTo(RESOLVED);
        assertThat(entry.getResolutionNote()).startsWith("Handler fixed in #482");
    }

    /**
     * A second resolution is refused rather than applied.
     *
     * <p>Two responders closing the same entry is the ordinary shape of an incident with several people in it.
     * Letting the second overwrite the first would discard the only durable record of what was actually done
     * about the fault, and it would do so silently — the screen would show a successful action either way.
     */
    @Test
    @DisplayName("resolving twice is refused, so the first account of what happened survives")
    void resolvingTwiceIsRefused() {
        DeadLetterEvent entry = entry();
        entry.resolve(UUID.randomUUID(), "First responder's note.", RESOLVED);

        assertThatThrownBy(() ->
                entry.resolve(UUID.randomUUID(), "Second responder's note.", RESOLVED.plusSeconds(60)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("already resolved");

        assertThat(entry.getResolutionNote()).isEqualTo("First responder's note.");
    }

    /** A note is optional. Requiring prose to close a queue entry produces the word "done". */
    @Test
    @DisplayName("a null note is accepted; the actor is what matters")
    void aNullNoteIsAccepted() {
        DeadLetterEvent entry = entry();
        UUID operator = UUID.randomUUID();

        entry.resolve(operator, null, RESOLVED);

        assertThat(entry.isResolved()).isTrue();
        assertThat(entry.getResolvedBy()).isEqualTo(operator);
        assertThat(entry.getResolutionNote()).isNull();
    }

    /** The column is {@code varchar(1000)}; a longer note is truncated rather than failing the write. */
    @Test
    @DisplayName("an over-long note is truncated to the column width")
    void anOverLongNoteIsTruncated() {
        DeadLetterEvent entry = entry();

        entry.resolve(UUID.randomUUID(), "x".repeat(2000), RESOLVED);

        assertThat(entry.getResolutionNote()).hasSize(1000);
    }

    /** {@code toString} never prints the payload, for the same reason {@link OutboxEvent} does not. */
    @Test
    @DisplayName("toString omits the payload")
    void toStringOmitsThePayload() {
        DeadLetterEvent entry = new DeadLetterEvent(
                UUID.randomUUID(), UUID.randomUUID(), "H", "t", "A", UUID.randomUUID(),
                "{\"secret\":\"do-not-log-me\"}", "err", (short) 5, CREATED);

        assertThat(entry.toString()).doesNotContain("do-not-log-me");
    }
}
