package com.nexora.search.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Parameter validation for the search filters, and the cursor binding they feed.
 *
 * <p>What reaches SQL is decided here: the date bounds (a calendar date's {@code until} covering the whole day), the
 * media literal the repository compares against, the sort, and the people kind. The binding test pins that a cursor
 * issued under one filter set is refused under another rather than silently continuing a different ordering.
 */
class SearchFiltersTest {

    private static final Instant NOW = Instant.parse("2026-10-01T09:00:00Z");

    private static ErrorCode codeOf(Runnable call) {
        try {
            call.run();
        } catch (NexoraException e) {
            return e.code();
        }
        throw new AssertionError("expected a NexoraException");
    }

    private static String fieldCodeOf(Runnable call) {
        try {
            call.run();
        } catch (NexoraException e) {
            return e.details().getFirst().field() + ":" + e.details().getFirst().code();
        }
        throw new AssertionError("expected a NexoraException");
    }

    @Nested
    @DisplayName("post filters")
    class Posts {

        @Test
        void absent_parameters_are_the_defaults() {
            SearchFilters.PostFilters filters = SearchFilters.PostFilters.parse(null, " ", null, null, false);

            assertThat(filters).isEqualTo(SearchFilters.PostFilters.defaults());
            assertThat(filters.sinceOrFloor()).isEqualTo(SearchFilters.PostFilters.FLOOR);
            assertThat(filters.untilOrCeiling()).isEqualTo(SearchFilters.PostFilters.CEILING);
        }

        @Test
        void a_calendar_until_covers_the_whole_utc_day() {
            SearchFilters.PostFilters filters =
                    SearchFilters.PostFilters.parse("2026-03-01", "2026-03-01", null, null, false);

            assertThat(filters.since()).isEqualTo(Instant.parse("2026-03-01T00:00:00Z"));
            assertThat(filters.until()).isEqualTo(Instant.parse("2026-03-02T00:00:00Z"));
        }

        @Test
        void an_instant_is_taken_exactly() {
            SearchFilters.PostFilters filters = SearchFilters.PostFilters.parse(
                    "2026-03-01T10:15:00Z", "2026-03-01T11:00:00Z", null, null, false);

            assertThat(filters.since()).isEqualTo(Instant.parse("2026-03-01T10:15:00Z"));
            assertThat(filters.until()).isEqualTo(Instant.parse("2026-03-01T11:00:00Z"));
        }

        @Test
        void an_unparseable_date_is_a_validation_error_on_its_field() {
            assertThat(fieldCodeOf(() -> SearchFilters.PostFilters.parse("yesterday", null, null, null, false)))
                    .isEqualTo("since:INVALID_DATE");
            assertThat(fieldCodeOf(() -> SearchFilters.PostFilters.parse(null, "2026-13-40", null, null, false)))
                    .isEqualTo("until:INVALID_DATE");
            assertThat(codeOf(() -> SearchFilters.PostFilters.parse("yesterday", null, null, null, false)))
                    .isEqualTo(ErrorCode.VALIDATION_FAILED);
        }

        @Test
        void a_range_that_ends_before_it_starts_is_refused() {
            assertThat(fieldCodeOf(() -> SearchFilters.PostFilters.parse(
                    "2026-03-05", "2026-03-01", null, null, false)))
                    .isEqualTo("until:BEFORE_SINCE");
            // Equal instants are an empty range, not a one-instant one.
            assertThat(fieldCodeOf(() -> SearchFilters.PostFilters.parse(
                    "2026-03-01T10:00:00Z", "2026-03-01T10:00:00Z", null, null, false)))
                    .isEqualTo("until:BEFORE_SINCE");
        }

        @Test
        void an_instant_outside_the_sentinels_is_out_of_range() {
            assertThat(fieldCodeOf(() -> SearchFilters.PostFilters.parse(
                    "1969-12-31T23:59:59Z", null, null, null, false)))
                    .isEqualTo("since:OUT_OF_RANGE");
        }

        @Test
        void has_media_maps_to_the_sql_literal() {
            assertThat(SearchFilters.PostFilters.parse(null, null, true, null, false).media())
                    .isEqualTo(SearchFilters.Media.WITH);
            assertThat(SearchFilters.PostFilters.parse(null, null, false, null, false).media())
                    .isEqualTo(SearchFilters.Media.WITHOUT);
            assertThat(SearchFilters.PostFilters.parse(null, null, null, null, false).media())
                    .isEqualTo(SearchFilters.Media.ANY);
        }

        @Test
        void the_videos_surface_fixes_media_and_refuses_a_contradiction() {
            assertThat(SearchFilters.PostFilters.parse(null, null, null, null, true).media())
                    .isEqualTo(SearchFilters.Media.VIDEO);
            assertThat(SearchFilters.PostFilters.parse(null, null, true, null, true).media())
                    .isEqualTo(SearchFilters.Media.VIDEO);
            assertThat(fieldCodeOf(() -> SearchFilters.PostFilters.parse(null, null, false, null, true)))
                    .isEqualTo("hasMedia:CONTRADICTS_VIDEOS");
        }

        @Test
        void sort_is_case_insensitive_and_closed() {
            assertThat(SearchFilters.PostFilters.parse(null, null, null, "RECENT", false).sort())
                    .isEqualTo(SearchFilters.Sort.RECENT);
            assertThat(SearchFilters.PostFilters.parse(null, null, null, " relevant ", false).sort())
                    .isEqualTo(SearchFilters.Sort.RELEVANT);
            assertThat(fieldCodeOf(() -> SearchFilters.PostFilters.parse(null, null, null, "popular", false)))
                    .isEqualTo("sort:INVALID");
        }
    }

    @Nested
    @DisplayName("people filters")
    class People {

        @Test
        void people_search_defaults_to_any_account() {
            assertThat(SearchFilters.PeopleFilters.parse(null, null, false))
                    .isEqualTo(SearchFilters.PeopleFilters.defaults());
        }

        @Test
        void the_creators_surface_defaults_to_creator_or_business() {
            assertThat(SearchFilters.PeopleFilters.parse(null, null, true).kind())
                    .isEqualTo(SearchFilters.PeopleFilters.Kind.PROFESSIONAL);
            assertThat(SearchFilters.PeopleFilters.parse(null, "Business", true).kind())
                    .isEqualTo(SearchFilters.PeopleFilters.Kind.BUSINESS);
            assertThat(SearchFilters.PeopleFilters.parse(null, "creator", false).kind())
                    .isEqualTo(SearchFilters.PeopleFilters.Kind.CREATOR);
        }

        @Test
        void verified_false_is_no_filter_not_an_unverified_listing() {
            assertThat(SearchFilters.PeopleFilters.parse(false, null, false).verifiedOnly()).isFalse();
            assertThat(SearchFilters.PeopleFilters.parse(true, null, false).verifiedOnly()).isTrue();
        }

        @Test
        void an_unknown_kind_is_refused() {
            assertThat(fieldCodeOf(() -> SearchFilters.PeopleFilters.parse(null, "personal", false)))
                    .isEqualTo("kind:INVALID");
        }
    }

    @Nested
    @DisplayName("cursor binding")
    class Binding {

        private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        private final SignedCursor cursors = new SignedCursor(PropertiesFixture.defaults(), clock);
        private final UUID viewer = Uuid7.generate();

        @Test
        void normalised_filters_hash_alike() {
            String a = SearchFilters.PostFilters.parse(null, null, null, "RECENT", false).filterHash("jaipur");
            String b = SearchFilters.PostFilters.parse("", null, null, "recent", false).filterHash("jaipur");

            assertThat(a).isEqualTo(b);
        }

        @Test
        void every_filter_and_the_query_change_the_hash() {
            SearchFilters.PostFilters base = SearchFilters.PostFilters.defaults();
            String hash = base.filterHash("jaipur");

            assertThat(base.filterHash("jaipur food")).isNotEqualTo(hash);
            assertThat(SearchFilters.PostFilters.parse("2026-01-01", null, null, null, false).filterHash("jaipur"))
                    .isNotEqualTo(hash);
            assertThat(SearchFilters.PostFilters.parse(null, "2026-01-01", null, null, false).filterHash("jaipur"))
                    .isNotEqualTo(hash);
            assertThat(SearchFilters.PostFilters.parse(null, null, true, null, false).filterHash("jaipur"))
                    .isNotEqualTo(hash);
            assertThat(SearchFilters.PostFilters.parse(null, null, null, "recent", false).filterHash("jaipur"))
                    .isNotEqualTo(hash);
        }

        @Test
        void a_cursor_round_trips_under_the_same_filters() {
            SearchFilters.PostFilters filters = SearchFilters.PostFilters.parse(null, null, true, "recent", false);
            UUID lastId = Uuid7.generate();
            Instant at = Instant.parse("2026-09-30T12:00:00.123Z");
            String encoded = cursors.encode(Cursor.ofInstant(at, lastId, viewer, SearchService.ENDPOINT_POSTS,
                    filters.filterHash("jaipur"), NOW));

            Cursor decoded = cursors.decode(encoded, viewer, SearchService.ENDPOINT_POSTS,
                    filters.filterHash("jaipur")).orElseThrow();

            assertThat(decoded.lastId()).isEqualTo(lastId);
            assertThat(decoded.sortKeyAsInstant()).isEqualTo(at);
        }

        @Test
        void a_relevance_cursor_carries_the_rank_exactly() {
            float rank = 0.0607927f;
            String encoded = cursors.encode(Cursor.ofScore(rank, Uuid7.generate(), viewer,
                    SearchService.ENDPOINT_POSTS, "h", NOW));

            double decoded = cursors.decode(encoded, viewer, SearchService.ENDPOINT_POSTS, "h")
                    .orElseThrow().sortKeyAsDouble();

            // The repository compares CAST(:afterRank AS real) against ts_rank's real, so the float must survive.
            assertThat((float) decoded).isEqualTo(rank);
        }

        @Test
        void a_cursor_is_refused_under_other_filters_another_endpoint_or_another_viewer() {
            SearchFilters.PostFilters relevant = SearchFilters.PostFilters.defaults();
            SearchFilters.PostFilters recent = SearchFilters.PostFilters.parse(null, null, null, "recent", false);
            String encoded = cursors.encode(Cursor.ofScore(0.5, Uuid7.generate(), viewer,
                    SearchService.ENDPOINT_POSTS, relevant.filterHash("jaipur"), NOW));

            assertThat(codeOf(() -> cursors.decode(encoded, viewer, SearchService.ENDPOINT_POSTS,
                    recent.filterHash("jaipur")))).isEqualTo(ErrorCode.INVALID_CURSOR);
            assertThat(codeOf(() -> cursors.decode(encoded, viewer, SearchService.ENDPOINT_VIDEOS,
                    relevant.filterHash("jaipur")))).isEqualTo(ErrorCode.INVALID_CURSOR);
            assertThat(codeOf(() -> cursors.decode(encoded, Uuid7.generate(), SearchService.ENDPOINT_POSTS,
                    relevant.filterHash("jaipur")))).isEqualTo(ErrorCode.INVALID_CURSOR);
        }

        @Test
        void no_cursor_is_a_first_page() {
            assertThat(cursors.decode(null, viewer, SearchService.ENDPOINT_POSTS, "h")).isEmpty();
            assertThatThrownBy(() -> cursors.decode("not-a-cursor", viewer, SearchService.ENDPOINT_POSTS, "h"))
                    .isInstanceOf(NexoraException.class);
        }
    }
}
