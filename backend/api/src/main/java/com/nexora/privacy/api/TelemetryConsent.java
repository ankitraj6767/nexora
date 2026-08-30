package com.nexora.privacy.api;

import java.util.Collection;
import java.util.Map;
import java.util.UUID;

/**
 * Whether a purpose may be pursued for an account. The single server-side answer.
 *
 * <h2>Why this lives in {@code privacy} and not in {@code analytics}</h2>
 * Because the rule is a privacy rule, and because {@code analytics} is not the only module that needs
 * it: {@code recommendations} has the identical question for {@link ConsentPurpose#PERSONALISATION}, and
 * {@code PRIVACY_MODEL.md} §8.2 rule 1 requires one enforcement path rather than a per-caller
 * reimplementation. Two modules each deciding what consent means is how one of them ends up wrong, and
 * the wrong one is discovered by a regulator rather than by a test.
 *
 * <p>{@code analytics} adds only what is specific to it — which bucket an event is in, whether the
 * client's claimed consent agrees, and whether the payload is clean. It never re-derives the answer
 * below.
 *
 * <h2>Every source must agree, and any refusal wins</h2>
 * There are three records of one decision and they can disagree:
 * <ol>
 *   <li>the account's resolved {@link PrivacySettings} flag,</li>
 *   <li>the append-only ledger in {@code privacy_consent_record},</li>
 *   <li>the regional default that applies when the user has chosen nothing.</li>
 * </ol>
 * The rule is an AND in the permissive direction: a refusal recorded anywhere refuses. That is what
 * makes a withdrawal effective the moment it lands in either place, rather than effective only once
 * both have been updated by whatever code path remembered to.
 *
 * <p>The one asymmetry is deliberate: an <b>explicit</b> user choice beats the regional default in both
 * directions ({@code PRIVACY_MODEL.md} §8.2 rule 3 — "Region is never used to weaken a user's explicit
 * choice", and equally it must not be used to override an explicit grant). Region decides only what
 * silence means.
 */
public interface TelemetryConsent {

    /**
     * The verdict for one account.
     *
     * <p>Never throws for an unknown or unloadable account: it returns a refusal with a reason. A
     * consent check that throws would be a consent check somebody wraps in a try/catch with a
     * permissive fallback.
     *
     * @param userId  the account, or {@code null} for an unauthenticated or pre-signup caller
     * @param purpose what is being asked
     */
    Verdict verify(UUID userId, ConsentPurpose purpose);

    /**
     * Verdicts for many accounts in one pass.
     *
     * <p>Exists because the ingestion endpoint receives a batch, and the per-account version inside a
     * loop is an N+1 against three tables. Every requested id is present in the result.
     */
    Map<UUID, Verdict> verify(Collection<UUID> userIds, ConsentPurpose purpose);

    /**
     * The outcome and why.
     *
     * @param permitted whether processing may proceed
     * @param reason    why, for metrics and for an operator asking "why did ingestion drop 90% today"
     * @param region    the profile applied, for the record
     */
    record Verdict(boolean permitted, Reason reason, PrivacyRegion region) {

        public static Verdict permit(Reason reason, PrivacyRegion region) {
            if (!reason.permits()) {
                throw new IllegalArgumentException(reason + " is not a permitting reason");
            }
            return new Verdict(true, reason, region);
        }

        public static Verdict refuse(Reason reason, PrivacyRegion region) {
            if (reason.permits()) {
                throw new IllegalArgumentException(reason + " is not a refusing reason");
            }
            return new Verdict(false, reason, region);
        }
    }

    /**
     * Why a verdict came out as it did.
     *
     * <p>Enumerated rather than a free-text message because it becomes a metric tag, and because the
     * distinction between "nobody has asked this user yet" and "this user said no" is the difference
     * between a product gap and correct behaviour. Without it, a dashboard showing a high drop rate
     * cannot tell an operator whether anything is wrong.
     */
    enum Reason {

        /** The user turned it on themselves. */
        GRANTED_EXPLICITLY(true),

        /**
         * The user has chosen nothing and their region's default is opt-out.
         *
         * <p>Counted separately from an explicit grant because the two are ethically different and
         * because the ratio between them is the honest measure of how much of our telemetry rests on a
         * default rather than on a decision.
         */
        GRANTED_BY_REGIONAL_DEFAULT(true),

        /** The user turned it off. Beats every default, in every region. */
        DENIED_EXPLICITLY(false),

        /** Opt-in region, and no grant has been recorded. The correct resting state, not a failure. */
        DENIED_NO_RECORDED_CONSENT(false),

        /** Consent was given and has since been withdrawn, or it expired. */
        DENIED_WITHDRAWN(false),

        /**
         * The account is a minor and the purpose is not available to minors.
         *
         * <p>{@code MINOR_UNDER_13}: nothing beyond strictly-necessary. {@code MINOR_13_17}: no
         * personalisation feature computation ({@code PRIVACY_MODEL.md} §10.1).
         */
        DENIED_MINOR(false),

        /** The account has restricted processing. Storage only, no analysis. */
        DENIED_RESTRICTED_PROCESSING(false),

        /** No such account, or it could not be loaded. */
        DENIED_UNKNOWN_ACCOUNT(false),

        /**
         * The settings or ledger store could not be read.
         *
         * <p>Fails closed, unlike the cache and unlike the read-budget limiters. The asymmetry is the
         * point: a rate limiter that fails closed stops people using the product, so it fails open. A
         * consent check that fails open collects data we may have no basis to collect, and the outage
         * that caused it is exactly when nobody is watching the drop-rate dashboard.
         */
        DENIED_STORE_UNAVAILABLE(false);

        private final boolean permits;

        Reason(boolean permits) {
            this.permits = permits;
        }

        public boolean permits() {
            return permits;
        }

        /** A stable, low-cardinality metric tag value. */
        public String tag() {
            return name().toLowerCase(java.util.Locale.ROOT);
        }
    }
}
