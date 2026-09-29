package com.nexora.search.domain;

import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;

import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Locale;

/**
 * The server-side filters search accepts, parsed and validated in one place.
 *
 * <h2>Why a filter is part of the cursor</h2>
 * Every filter here changes which rows a query returns, so each one goes into the cursor's filter hash
 * ({@link PostFilters#filterHash}). A cursor issued for "videos this week, newest first" presented with
 * "all posts, most relevant" is then refused as {@code INVALID_CURSOR} instead of silently continuing one
 * ordering from a position in another — which would skip or repeat results with nothing to show it.
 *
 * <h2>Why the index columns are pre-filters</h2>
 * {@code media_kind}, {@code verified} and {@code account_kind} narrow the candidate set. None of them decide
 * visibility: every surviving candidate still passes the same gate {@code SearchService} applies to an
 * unfiltered search, so a filter can only ever remove results, never add one the viewer could not see.
 */
public final class SearchFilters {

    private SearchFilters() {
    }

    /** How post results are ordered. */
    public enum Sort {
        /** Text relevance, newest first among equals. The default. */
        RELEVANT,
        /** Newest first, relevance ignored beyond matching at all. */
        RECENT;

        static Sort parse(String raw) {
            if (raw == null || raw.isBlank()) {
                return RELEVANT;
            }
            return switch (raw.strip().toLowerCase(Locale.ROOT)) {
                case "relevant" -> RELEVANT;
                case "recent" -> RECENT;
                default -> throw NexoraException.validation("sort", "INVALID",
                        "Sort by 'relevant' or 'recent'.");
            };
        }
    }

    /**
     * Which posts by media. Values are the literal the repository's SQL compares against, so the mapping from a
     * request parameter to a predicate is visible in one place.
     */
    public enum Media {
        ANY, WITH, WITHOUT, VIDEO
    }

    /**
     * Post (and video) search filters.
     *
     * @param since inclusive lower bound on the post's creation time, or null for no bound
     * @param until exclusive upper bound, or null for no bound
     */
    public record PostFilters(Instant since, Instant until, Media media, Sort sort) {

        /**
         * The earliest instant the query uses when there is no lower bound. A sentinel rather than a null bind:
         * a null timestamp parameter in a native query has no type PostgreSQL can infer.
         */
        static final Instant FLOOR = Instant.parse("1970-01-01T00:00:00Z");

        /** The upper sentinel, for the same reason. Well inside timestamptz's range. */
        static final Instant CEILING = Instant.parse("9999-12-31T00:00:00Z");

        public static PostFilters defaults() {
            return new PostFilters(null, null, Media.ANY, Sort.RELEVANT);
        }

        /**
         * Parses the request parameters.
         *
         * <p>Dates accept either a calendar date ({@code 2025-03-01}) or a full ISO-8601 instant. A date is a UTC
         * day, and {@code until} is inclusive of that whole day — "until 1 March" means through the end of it,
         * which is what a date picker's user means. An instant is taken exactly.
         *
         * @param hasMedia {@code true} for posts with media, {@code false} for text-only, null for either
         * @param videoOnly the Videos surface, which fixes the media filter. Passing {@code hasMedia=false}
         *                  alongside it is a contradiction and is refused rather than silently ignored
         * @throws NexoraException {@code VALIDATION_FAILED} for an unparseable date, {@code until} before
         *         {@code since}, an unknown sort, or a media filter that contradicts the surface
         */
        public static PostFilters parse(String since, String until, Boolean hasMedia, String sort,
                                        boolean videoOnly) {
            Instant from = parseBound("since", since, false);
            Instant to = parseBound("until", until, true);
            if (from != null && to != null && !to.isAfter(from)) {
                throw NexoraException.validation("until", "BEFORE_SINCE",
                        "The end of the date range must be after its start.");
            }

            Media media;
            if (videoOnly) {
                if (Boolean.FALSE.equals(hasMedia)) {
                    throw NexoraException.validation("hasMedia", "CONTRADICTS_VIDEOS",
                            "Video results always have media.");
                }
                media = Media.VIDEO;
            } else if (hasMedia == null) {
                media = Media.ANY;
            } else {
                media = hasMedia ? Media.WITH : Media.WITHOUT;
            }
            return new PostFilters(from, to, media, Sort.parse(sort));
        }

        Instant sinceOrFloor() {
            return since == null ? FLOOR : since;
        }

        Instant untilOrCeiling() {
            return until == null ? CEILING : until;
        }

        /**
         * The cursor binding: the endpoint's query plus every filter. Normalised values, so {@code sort=RECENT}
         * and {@code sort=recent} continue each other's pages.
         */
        public String filterHash(String term) {
            return SignedCursor.filterHash(term, since, until, media, sort);
        }

        private static Instant parseBound(String field, String raw, boolean endOfDay) {
            if (raw == null || raw.isBlank()) {
                return null;
            }
            String value = raw.strip();
            try {
                if (value.length() == 10) {
                    LocalDate date = LocalDate.parse(value);
                    return (endOfDay ? date.plusDays(1) : date).atStartOfDay(ZoneOffset.UTC).toInstant();
                }
                Instant instant = Instant.parse(value);
                if (instant.isBefore(FLOOR) || instant.isAfter(CEILING)) {
                    throw NexoraException.validation(field, "OUT_OF_RANGE", "That date is out of range.");
                }
                return instant;
            } catch (DateTimeException e) {
                throw NexoraException.validation(field, "INVALID_DATE",
                        "Use a date like 2025-03-01 or an ISO-8601 timestamp.");
            }
        }
    }

    /**
     * People search filters.
     *
     * @param verifiedOnly only accounts whose profile is verified
     * @param kind         the literal the repository compares {@code account_kind} against
     */
    public record PeopleFilters(boolean verifiedOnly, Kind kind) {

        /**
         * Which accounts by professional kind. {@code PROFESSIONAL} is "creator or business" — the Creators
         * surface, where somebody looking for a shop and somebody looking for a video maker both expect to be.
         */
        public enum Kind {
            ANY, CREATOR, BUSINESS, PROFESSIONAL
        }

        public static PeopleFilters defaults() {
            return new PeopleFilters(false, Kind.ANY);
        }

        /**
         * @param verified {@code true} restricts to verified profiles. {@code false} and absent both mean "no
         *                 filter": a filter for <em>unverified</em> accounts has no use and would read as a way
         *                 to list who has not been verified
         * @param kind     {@code creator}, {@code business}, or absent
         * @param creatorsOnly the Creators surface, which fixes the kind to {@code PROFESSIONAL} unless a
         *                     narrower one of the two was asked for
         */
        public static PeopleFilters parse(Boolean verified, String kind, boolean creatorsOnly) {
            Kind parsed = kind == null || kind.isBlank()
                    ? (creatorsOnly ? Kind.PROFESSIONAL : Kind.ANY)
                    : switch (kind.strip().toLowerCase(Locale.ROOT)) {
                        case "creator" -> Kind.CREATOR;
                        case "business" -> Kind.BUSINESS;
                        default -> throw NexoraException.validation("kind", "INVALID",
                                "Filter by 'creator' or 'business'.");
                    };
            return new PeopleFilters(Boolean.TRUE.equals(verified), parsed);
        }
    }
}
