package com.nexora.privacy.domain;

import com.nexora.privacy.api.ConsentDecision;
import com.nexora.privacy.api.ConsentPurpose;
import com.nexora.privacy.api.PrivacyRegion;
import com.nexora.privacy.infrastructure.ConsentLedgerStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.Optional;
import java.util.UUID;

/**
 * Honours a {@code Sec-GPC: 1} request header as a withdrawal of analytics and personalisation consent.
 *
 * <h2>What this closes</h2>
 * {@code PRIVACY_MODEL.md} §8.2 states that a {@code Sec-GPC: 1} signal from a {@code US_STATE} caller sets
 * {@code analytics_telemetry} and {@code personalised_recommendations} to false, recorded in
 * {@code privacy_consent_record} with mechanism {@code GPC_SIGNAL}. {@code privacy_consent_record.mechanism}
 * enumerated {@code GPC_SIGNAL} in its check constraint from the first migration. <b>No code read the header and
 * nothing ever wrote that mechanism.</b>
 *
 * <p>Global Privacy Control is a legally recognised opt-out signal in several US state regimes. A published
 * commitment to honour it, backed by an enum value and no reader, is a worse position than not claiming it.
 *
 * <h2>Why a withdrawal record and not a settings write</h2>
 * The signal is a statement by a browser about a person's standing preference; it is not the person opening the
 * settings screen. Writing their stored settings would make the change look like something they did in the
 * product, and would <em>persist after the header stops arriving</em> — so someone who switched browsers would
 * find their account silently opted out with no record of why.
 *
 * <p>A ledger row is the honest encoding, and it is also sufficient: {@code ConsentRule} treats a refusal in the
 * ledger as decisive regardless of the settings row, so an appended {@code WITHDRAWN} stops collection without
 * touching anything the user owns. The record carries the mechanism, so the reason is legible later.
 *
 * <h2>Idempotency, which is the whole engineering problem here</h2>
 * This runs on every authenticated request. A naive implementation appends two rows per request, and a browser
 * sending the header would write thousands of identical withdrawal records a day into an append-only table — the
 * ledger would become unreadable and the table would dominate the database.
 *
 * <p>So: read the latest record per purpose first, and append only when it is not already a {@code GPC_SIGNAL}
 * withdrawal. In the steady state this is two indexed single-row reads and no write. It is deliberately not cached
 * in Redis: the read is on the primary key of a small table, and a cache here would be a place for a stale
 * "already withdrawn" to suppress a genuine re-grant.
 *
 * <h2>Scope: wherever an opt-out is the thing that has meaning</h2>
 * Applied per purpose, gated on {@link PrivacyRegion#basisFor} being {@link PrivacyRegion.Basis#OPT_OUT}, rather
 * than on the region being {@link PrivacyRegion#US_STATE}.
 *
 * <p>{@code PRIVACY_MODEL.md} §8.2 names {@code US_STATE}, because that is where GPC is legally binding. This is
 * deliberately wider, and the reasoning is worth stating because it departs from the document:
 *
 * <ul>
 *   <li>In an {@code OPT_IN} region ({@code EU_UK}, {@code IN}) nothing consent-gated fires until it is granted,
 *       so a withdrawal is already the standing state. A row there changes nothing that {@code ConsentRule} would
 *       not already decide.</li>
 *   <li>{@code ROW} carries the same {@code OPT_OUT} basis as {@code US_STATE}. A rule keyed on the region name
 *       would ignore somebody's explicit opt-out for no reason but where they live — in a region whose own design
 *       promises "a prominent opt-out in settings". GPC <em>is</em> that opt-out, expressed by the browser
 *       instead of the settings screen.</li>
 * </ul>
 *
 * <p>Deriving from the basis rather than from a list of region names also means a new opt-out region added to
 * {@link PrivacyRegion} is covered on the day it is added, instead of being silently excluded by a list nobody
 * remembers to extend. The narrow reading of §8.2 is satisfied either way: {@code US_STATE} is covered, which is
 * the legal requirement, and going wider only ever collects less.
 *
 * <p>A re-grant is <b>not</b> implemented, and the asymmetry is intentional: the absence of the header is not a
 * statement. A browser that has never sent it, a client that does not implement it, and a person who has turned
 * it off are indistinguishable from here, and reading "no header" as consent would let a missing feature grant
 * permission. Undoing a GPC withdrawal is done from the settings screen, which produces a {@code SETTINGS}
 * record — a deliberate act, recorded as one.
 */
@Component
public class GpcWithdrawalRecorder {

    private static final Logger log = LoggerFactory.getLogger(GpcWithdrawalRecorder.class);

    /**
     * The mechanism recorded, matching {@code privacy_consent_record}'s check constraint.
     *
     * <p>The value that made this class's absence detectable: the constraint has allowed it since {@code V1001}
     * and no row had ever carried it.
     */
    private static final String MECHANISM = "GPC_SIGNAL";

    /**
     * The consent notice version a GPC withdrawal is recorded against.
     *
     * <p>Zero, and not {@code PrivacySettingsService.CONSENT_NOTICE_VERSION}. A version on a consent record says
     * which notice the person was shown when they decided; a GPC signal is a standing browser preference made
     * against no notice of ours at all. Recording the current notice version would assert they had read something
     * they have never seen, which is exactly the kind of claim a consent ledger exists to make checkable.
     */
    private static final int NO_NOTICE_VERSION = 0;

    private final ConsentLedgerStore ledger;
    private final RegionalPolicyResolver regions;
    private final Clock clock;

    public GpcWithdrawalRecorder(ConsentLedgerStore ledger,
                                 RegionalPolicyResolver regions,
                                 Clock clock) {
        this.ledger = ledger;
        this.regions = regions;
        this.clock = clock;
    }

    /**
     * Records the withdrawal, if it is not already recorded.
     *
     * <p>{@code REQUIRES_NEW}, so this never joins the handler's transaction. Two reasons, and the second is the
     * important one. A consent record must not be rolled back because the request it arrived on failed — the
     * person's preference does not depend on whether their timeline loaded. And a signal must not be able to mark
     * the handler's transaction rollback-only, which is what an exception from here would do even though
     * {@code PostAuthorizationSignalInterceptor} catches it: catching an exception does not un-mark a transaction
     * for rollback, and this repository has already paid for that lesson once in {@code NotificationService}.
     *
     * <p>Takes the correlation id as a parameter rather than reading {@code RequestContext} itself. That is what
     * {@code LayerArchTest.domainIsTransportAgnostic} requires and the reason is not stylistic: a domain class that
     * reaches for ambient request state cannot be called from a worker or a test, and the first version of this
     * class read both the header and the request id here — which the arch test refused, correctly.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void record(UUID userId, String requestId) {
        PrivacyRegion region = regions.resolve(userId);

        for (ConsentPurpose purpose : ConsentPurpose.values()) {
            if (purpose.setting() == null) {
                // A purpose with no privacy setting behind it is not one GPC speaks to.
                continue;
            }
            if (region.basisFor(purpose) != PrivacyRegion.Basis.OPT_OUT) {
                // Per purpose, not per region, because a region could in principle be opt-in for one and
                // opt-out for the other. None currently is, and writing the check per region would be the
                // version that quietly does the wrong thing on the day one is.
                continue;
            }
            if (alreadyWithdrawnByGpc(userId, purpose)) {
                continue;
            }
            ledger.append(
                    userId,
                    null,
                    purpose,
                    // WITHDRAWN rather than DENIED, deliberately, and the distinction is the one
                    // ConsentDecision.Outcome documents: DENIED is "asked and said no", WITHDRAWN is "this is
                    // being taken back". A US_STATE account's default is collection-permitted, so a GPC signal
                    // is taking something back rather than declining an offer that was never made.
                    ConsentDecision.Outcome.WITHDRAWN,
                    NO_NOTICE_VERSION,
                    MECHANISM,
                    region.name(),
                    requestId,
                    clock.instant(),
                    null);
            log.info("Recorded a GPC withdrawal of {} for {}", purpose, userId);
        }
    }

    /**
     * Whether the newest record for this purpose is already a GPC withdrawal.
     *
     * <p>Checks the <b>mechanism is ours as well as the outcome</b>, which is what makes a re-appended row the
     * right behaviour in one specific case: if the user has since granted consent through the settings screen, the
     * newest record is a {@code SETTINGS} grant, and a browser still sending the header should withdraw it again.
     * Comparing only the outcome would leave that grant standing while the signal said otherwise.
     *
     * <p>The mechanism is not on {@link ConsentDecision}, so this asks the store directly. Widening
     * {@code ConsentDecision} to carry it was the alternative and was worse: the record is consumed by
     * {@code ConsentRule}, whose whole job is to be indifferent to how a decision was reached.
     */
    private boolean alreadyWithdrawnByGpc(UUID userId, ConsentPurpose purpose) {
        Optional<String> mechanism = ledger.latestMechanismFor(userId, purpose);
        return mechanism.filter(MECHANISM::equals).isPresent();
    }
}
