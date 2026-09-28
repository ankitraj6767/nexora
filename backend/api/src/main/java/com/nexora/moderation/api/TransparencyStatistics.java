package com.nexora.moderation.api;

import com.fasterxml.jackson.annotation.JsonValue;

import java.time.LocalDate;
import java.util.Map;

/**
 * Aggregate, suppressed moderation activity for a period — the body of a transparency report.
 *
 * <p>The only aggregate read of moderation data another module may make, and it never returns a raw small count:
 * every cell below the suppression threshold comes back as {@code "<10"}, with complementary suppression where a
 * single hidden cell could otherwise be recovered by subtracting the others from a published total. What a caller
 * receives is already safe to publish.
 */
public interface TransparencyStatistics {

    /** The fixed k: any count under it is withheld. */
    int SUPPRESSION_THRESHOLD = 10;

    /**
     * Compiles the report for {@code [periodStart, periodEnd]}, both inclusive, as UTC calendar days.
     */
    Report compile(LocalDate periodStart, LocalDate periodEnd);

    /**
     * @param reports         reports received, by the reason the reporter chose
     * @param cases           cases opened, by source ({@code USER_REPORT}, {@code SYSTEM_DETECTOR}, ...)
     * @param decisions       decisions taken in the period
     * @param appeals         appeals filed and decided in the period
     * @param timeToDecision  how long cases decided in the period took
     * @param geoRestrictions {@code GEO_RESTRICTION} decisions — content withheld in a jurisdiction
     */
    record Report(LocalDate periodStart, LocalDate periodEnd, int suppressionThreshold, Table reports, Table cases,
                  Decisions decisions, Appeals appeals, TimeToDecision timeToDecision,
                  GeoRestrictions geoRestrictions) {
    }

    /** A total and its breakdown. The breakdown lists every known category, including empty ones. */
    record Table(Cell total, Map<String, Cell> breakdown) {
    }

    /**
     * @param reversed decisions in the period that have since been reversed
     */
    record Decisions(Cell total, Map<String, Cell> byAction, Map<String, Cell> byReason, Cell reversed) {
    }

    record Appeals(Cell filed, Cell decided, Cell overturned, Map<String, Cell> byOutcome) {
    }

    /**
     * @param medianSeconds null when too few cases were decided for a median to be published
     */
    record TimeToDecision(Cell decidedCases, Long medianSeconds) {
    }

    /**
     * @param fromLegalNotices those on a case raised by a legal notice or a legal-removal report
     */
    record GeoRestrictions(Cell total, Cell fromLegalNotices) {
    }

    /**
     * One published number: the count, or {@code "<k"} when it is under the threshold.
     *
     * <p>A suppressed cell does not hold its value at all, so nothing downstream can serialise it by accident.
     */
    record Cell(Long value, String suppressedAs) {

        public static Cell of(long count, int threshold) {
            return count >= threshold ? new Cell(count, null) : suppressed(threshold);
        }

        public static Cell suppressed(int threshold) {
            return new Cell(null, "<" + threshold);
        }

        public boolean isSuppressed() {
            return value == null;
        }

        @JsonValue
        public Object json() {
            return value != null ? value : suppressedAs;
        }
    }
}
