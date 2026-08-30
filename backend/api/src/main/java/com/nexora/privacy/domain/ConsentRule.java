package com.nexora.privacy.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.privacy.api.ConsentDecision;
import com.nexora.privacy.api.ConsentPurpose;
import com.nexora.privacy.api.PrivacyRegion;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.api.TelemetryConsent;
import com.nexora.privacy.api.TelemetryConsent.Reason;
import com.nexora.privacy.api.TelemetryConsent.Verdict;

import java.time.Instant;
import java.util.Optional;

/**
 * The consent decision, as a pure function.
 *
 * <h2>Why the rule is separated from the reads</h2>
 * Same reason as {@code FlagEvaluator}: this is the part that has to be right, and it is the part that is
 * hardest to test through a service that needs three repositories, a clock and a Spring context. Every
 * branch below is reachable from a plain unit test with no database, which is the only way the awkward
 * combinations — an explicit grant against a withdrawn ledger row, a minor in an opt-out region — get
 * covered at all.
 *
 * <h2>The order is the design</h2>
 * <ol>
 *   <li><b>Hard limits first.</b> Restricted processing and age band are not preferences; no consent can
 *       override them, so they are checked before anything is read about what the user chose.</li>
 *   <li><b>A recorded refusal next.</b> Before any grant is considered, because a withdrawal must take
 *       effect immediately and unconditionally.</li>
 *   <li><b>An explicit choice next.</b> In both directions. Region decides what silence means and
 *       nothing more ({@code PRIVACY_MODEL.md} §8.2 rule 3).</li>
 *   <li><b>The regional default last.</b> Only reached when the user has chosen nothing.</li>
 * </ol>
 *
 * <p>Getting this order wrong is not a subtle bug. Checking the regional default before the explicit
 * choice would mean a user in an opt-out region who turned telemetry off kept being measured.
 */
final class ConsentRule {

    private ConsentRule() {
    }

    /**
     * Decides.
     *
     * @param account  the account, never null — an absent account is refused by the caller, which is the
     *                 only branch that does not need any of the rest of this
     * @param settings the resolved settings for that account
     * @param ledger   the latest ledger row for this purpose, if any
     * @param now      for evaluating {@code expires_at}
     */
    static Verdict decide(AccountDirectory.Account account,
                          PrivacySettings settings,
                          Optional<ConsentDecision> ledger,
                          ConsentPurpose purpose,
                          Instant now) {

        PrivacyRegion region = PrivacyRegion.fromStored(account.region())
                .orElseGet(PrivacyRegion::strictest);

        // ---------------------------------------------------------------- 1. hard limits
        if (account.restrictedProcessing()) {
            return Verdict.refuse(Reason.DENIED_RESTRICTED_PROCESSING, region);
        }
        if (!purpose.availableTo(account.ageBand())) {
            return Verdict.refuse(Reason.DENIED_MINOR, region);
        }
        if (purpose.setting() == null) {
            // ADVERTISING and MARKETING_EMAIL have no user-facing setting, which means there is no way
            // for somebody to change their mind in-product. Refused rather than treated as ungated:
            // nothing collects for these purposes, and the day something does, it will have to add the
            // setting first in order to get past this line.
            return Verdict.refuse(Reason.DENIED_NO_RECORDED_CONSENT, region);
        }

        // ---------------------------------------------------------------- 2. a recorded refusal
        if (ledger.isPresent() && !ledger.get().permitsAt(now)) {
            ConsentDecision.Outcome outcome = ledger.get().outcome();
            // WITHDRAWN and an expired GRANTED are reported as a withdrawal; an outright DENIED is
            // reported as an explicit denial. The distinction is not cosmetic: "granted then taken back"
            // and "asked and said no" are different product situations, and only the first means we once
            // had a basis for data we may still be holding.
            Reason reason = outcome == ConsentDecision.Outcome.DENIED
                    ? Reason.DENIED_EXPLICITLY
                    : Reason.DENIED_WITHDRAWN;
            return Verdict.refuse(reason, region);
        }

        // ---------------------------------------------------------------- 3. an explicit choice
        boolean explicit = settings.isExplicit(purpose.setting());
        boolean flag = settings.flag(purpose.setting());
        if (explicit) {
            return flag
                    ? Verdict.permit(Reason.GRANTED_EXPLICITLY, region)
                    : Verdict.refuse(Reason.DENIED_EXPLICITLY, region);
        }

        // ---------------------------------------------------------------- 4. the regional default
        if (region.basisFor(purpose).requiresRecordedConsent()) {
            // Opt-in. A ledger grant counts as the explicit decision it is — it came from a banner or a
            // signup flow rather than from the settings screen, and treating it as less than explicit
            // would mean a user who accepted a consent prompt was still not measured.
            return ledger.filter(decision -> decision.permitsAt(now))
                    .map(decision -> Verdict.permit(Reason.GRANTED_EXPLICITLY, region))
                    .orElseGet(() -> Verdict.refuse(Reason.DENIED_NO_RECORDED_CONSENT, region));
        }

        // Opt-out, and the user has chosen nothing. The resolved default decides, which is still `false`
        // for a minor even here — the age-band default is not a regional matter.
        return flag
                ? Verdict.permit(Reason.GRANTED_BY_REGIONAL_DEFAULT, region)
                : Verdict.refuse(Reason.DENIED_NO_RECORDED_CONSENT, region);
    }

    /** The verdict for a caller we cannot identify. */
    static Verdict anonymous() {
        // Strictest profile, and in the strictest profile silence is a refusal. Note this is not
        // DENIED_UNKNOWN_ACCOUNT: there is nothing wrong, the caller simply has no recorded decision.
        return Verdict.refuse(Reason.DENIED_NO_RECORDED_CONSENT, PrivacyRegion.strictest());
    }

    static Verdict unknownAccount() {
        return Verdict.refuse(Reason.DENIED_UNKNOWN_ACCOUNT, PrivacyRegion.strictest());
    }

    static Verdict storeUnavailable() {
        return Verdict.refuse(Reason.DENIED_STORE_UNAVAILABLE, PrivacyRegion.strictest());
    }

    /** Exposed for the port implementation, which needs the same class-visible helpers. */
    static TelemetryConsent.Verdict refuse(Reason reason, PrivacyRegion region) {
        return Verdict.refuse(reason, region);
    }
}
