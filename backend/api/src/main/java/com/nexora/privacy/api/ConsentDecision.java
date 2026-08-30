package com.nexora.privacy.api;

import java.time.Instant;
import java.util.Locale;
import java.util.Optional;

/**
 * One row of the consent ledger, as far as a reader needs it.
 *
 * <p>{@code privacy_consent_record} is append-only: a withdrawal is a new row and nothing is ever
 * overwritten ({@code PRIVACY_MODEL.md} §8.1). So a reader always wants the <em>latest</em> row for a
 * subject and purpose, and this record is that row.
 *
 * @param outcome    what was decided
 * @param version    the consent notice version the decision was made against
 * @param region     the region the decision was made under, as recorded — not as it is now. An account
 *                   that moved does not retroactively change what it was asked
 * @param decidedAt  when
 * @param expiresAt  when the decision stops counting, or null for no expiry
 */
public record ConsentDecision(
        Outcome outcome,
        int version,
        String region,
        Instant decidedAt,
        Instant expiresAt
) {

    public enum Outcome {
        GRANTED,
        DENIED,
        /** Consent previously given and since taken back. A refusal, and evidence that one was given. */
        WITHDRAWN;

        /**
         * Whether this outcome permits processing.
         *
         * <p>Only {@link #GRANTED}. Written as an allow-list rather than {@code != DENIED} so that
         * adding a fourth outcome later does not silently make it permissive — the failure mode of a
         * deny-list over an enum somebody else will extend.
         */
        public boolean permits() {
            return this == GRANTED;
        }

        public static Optional<Outcome> fromStored(String stored) {
            if (stored == null || stored.isBlank()) {
                return Optional.empty();
            }
            try {
                return Optional.of(valueOf(stored.strip().toUpperCase(Locale.ROOT)));
            } catch (IllegalArgumentException e) {
                return Optional.empty();
            }
        }
    }

    /**
     * Whether this decision permits processing as at {@code now}.
     *
     * <p>An expired grant is not a grant. The column is nullable and is currently written by nothing, so
     * in practice every stored decision is open-ended — but honouring it here means the day a
     * jurisdiction requires re-consent every twelve months, setting the column is the whole change.
     */
    public boolean permitsAt(Instant now) {
        if (!outcome.permits()) {
            return false;
        }
        return expiresAt == null || expiresAt.isAfter(now);
    }
}
