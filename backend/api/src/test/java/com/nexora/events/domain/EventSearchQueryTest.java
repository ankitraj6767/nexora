package com.nexora.events.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * What an event search sends to SQL: cleaned text, an escaped partial-title pattern, the upcoming default, and the
 * cursor binding.
 */
class EventSearchQueryTest {

    @Test
    void text_is_trimmed_and_whitespace_collapsed_with_case_kept() {
        EventSearchQuery query = EventSearchQuery.parse("  Jaipur \t  Meetup ", null);

        assertThat(query.text()).isEqualTo("Jaipur Meetup");
        assertThat(query.contains()).isEqualTo("%jaipur meetup%");
    }

    @Test
    void upcoming_defaults_to_true_and_false_is_honoured() {
        assertThat(EventSearchQuery.parse("meetup", null).upcoming()).isTrue();
        assertThat(EventSearchQuery.parse("meetup", true).upcoming()).isTrue();
        assertThat(EventSearchQuery.parse("meetup", false).upcoming()).isFalse();
    }

    @Test
    void like_wildcards_are_escaped() {
        assertThat(EventSearchQuery.parse("50%_off\\", null).contains()).isEqualTo("%50\\%\\_off\\\\%");
    }

    @Test
    void a_too_short_query_is_an_empty_page_not_an_error() {
        assertThat(EventSearchQuery.parse(null, null)).isNull();
        assertThat(EventSearchQuery.parse("  a  ", null)).isNull();
        assertThat(EventSearchQuery.parse("ab", null)).isNotNull();
    }

    @Test
    void length_is_counted_in_code_points() {
        // Two emoji are two code points (four chars): long enough.
        assertThat(EventSearchQuery.parse("🎉🎉", null)).isNotNull();
        String atLimit = "🎉".repeat(EventSearchQuery.MAX_LENGTH);
        assertThat(EventSearchQuery.parse(atLimit, null)).isNotNull();
    }

    @Test
    void an_over_long_query_is_a_validation_error() {
        String tooLong = "a".repeat(EventSearchQuery.MAX_LENGTH + 1);

        assertThatThrownBy(() -> EventSearchQuery.parse(tooLong, null))
                .isInstanceOfSatisfying(NexoraException.class, e -> {
                    assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
                    assertThat(e.details().getFirst().field()).isEqualTo("q");
                });
    }

    @Test
    void the_cursor_binding_ignores_case_but_not_the_query_or_upcoming() {
        String hash = EventSearchQuery.parse("Meetup", null).filterHash();

        assertThat(EventSearchQuery.parse("meetup", true).filterHash()).isEqualTo(hash);
        assertThat(EventSearchQuery.parse("meetup", false).filterHash()).isNotEqualTo(hash);
        assertThat(EventSearchQuery.parse("meetups", null).filterHash()).isNotEqualTo(hash);
    }
}
