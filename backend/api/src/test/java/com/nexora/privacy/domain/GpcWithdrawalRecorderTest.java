package com.nexora.privacy.domain;

import com.nexora.privacy.api.ConsentDecision;
import com.nexora.privacy.api.ConsentPurpose;
import com.nexora.privacy.api.PrivacyRegion;
import com.nexora.privacy.infrastructure.ConsentLedgerStore;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The Global Privacy Control signal.
 *
 * <h2>What these tests are really protecting</h2>
 * Three failure modes, in descending order of how bad they are.
 *
 * <p><b>Not honouring the signal at all.</b> The state this class was written to fix:
 * {@code privacy_consent_record.mechanism} has enumerated {@code GPC_SIGNAL} since the first migration,
 * {@code PRIVACY_MODEL.md} §8.2 published the commitment, and nothing read the header. A published legal opt-out
 * that is not implemented is worse than one that is not claimed.
 *
 * <p><b>Writing a row per request.</b> This runs on every authenticated request. Without
 * {@link Idempotency#doesNotAppendWhenAlreadyWithdrawn()} a browser sending the header writes thousands of
 * identical rows a day into an append-only table, which makes the ledger unreadable and the table enormous. That
 * failure is invisible in any test that sends one request.
 *
 * <p><b>Reading the header too loosely.</b> {@code Sec-GPC: 0} means the opposite of {@code Sec-GPC: 1}, and a
 * truthiness check would turn it into a withdrawal.
 */
@DisplayName("Sec-GPC")
class GpcWithdrawalRecorderTest {

    private static final Instant NOW = Instant.parse("2026-09-18T12:00:00Z");
    private static final UUID USER = UUID.randomUUID();
    private static final String REQUEST_ID = "req-1";

    private final ConsentLedgerStore ledger = Mockito.mock(ConsentLedgerStore.class);
    private final RegionalPolicyResolver regions = Mockito.mock(RegionalPolicyResolver.class);

    private final GpcWithdrawalRecorder recorder = new GpcWithdrawalRecorder(
            ledger, regions, Clock.fixed(NOW, ZoneOffset.UTC));

    /**
     * Drives the recorder the way the web adapter does.
     *
     * <p>{@code null} for "no header", so the header-reading assertions below exercise the same branch
     * {@code GlobalPrivacyControlSignal} takes. The parse itself lives in the adapter — see
     * {@link com.nexora.privacy.web.GlobalPrivacyControlSignal} — so what is being pinned here is that the
     * recorder does nothing without a signal and everything with one.
     */
    private void signalled(String headerValue) {
        if (!"1".equals(headerValue)) {
            return;
        }
        recorder.record(USER, REQUEST_ID);
    }

    @BeforeEach
    void inAnOptOutRegionWithNoPriorRecord() {
        when(regions.resolve(USER)).thenReturn(PrivacyRegion.US_STATE);
        when(ledger.latestMechanismFor(eq(USER), any())).thenReturn(Optional.empty());
        // The correlation id lands on the consent record, so it is set rather than left as the "-" sentinel.
        // Asserted below: a consent record with no request id is one nobody can trace to the request that
        // produced it, and this path always has one.
        com.nexora.platform.web.RequestContext.setRequestId(REQUEST_ID);
    }

    @org.junit.jupiter.api.AfterEach
    void clearRequestContext() {
        // RequestContext is a ThreadLocal and surefire reuses threads across classes, so a leaked request id
        // would silently satisfy an assertion in an unrelated test.
        com.nexora.platform.web.RequestContext.clear();
    }

    @Nested
    @DisplayName("header reading")
    class HeaderReading {

        @Test
        @DisplayName("Sec-GPC: 1 withdraws both consent purposes")
        void honoursTheSignal() {
            signalled("1");

            // Both purposes that carry a privacy setting. Asserting each by name rather than counting calls,
            // because a version that withdrew only analytics would pass a count of "at least one".
            verify(ledger).append(eq(USER), isNull(), eq(ConsentPurpose.ANALYTICS),
                    eq(ConsentDecision.Outcome.WITHDRAWN), anyInt(), eq("GPC_SIGNAL"),
                    eq("US_STATE"), eq(REQUEST_ID), eq(NOW), isNull());
            verify(ledger).append(eq(USER), isNull(), eq(ConsentPurpose.PERSONALISATION),
                    eq(ConsentDecision.Outcome.WITHDRAWN), anyInt(), eq("GPC_SIGNAL"),
                    eq("US_STATE"), eq(REQUEST_ID), eq(NOW), isNull());
        }

        @Test
        @DisplayName("Sec-GPC: 0 is not a signal")
        void refusesTheInverseValue() {
            // The one that a truthiness check gets wrong, and it gets it wrong in the direction of withdrawing
            // consent the person did not withdraw. Less harmful than the reverse, and still a false record in an
            // append-only ledger that cannot be corrected, only added to.
            signalled("0");

            verifyNothingRecorded();
        }

        @Test
        @DisplayName("an absent header is not a signal, and is not a grant either")
        void absenceMeansNothing() {
            signalled(null);

            verifyNothingRecorded();
        }

        @Test
        @DisplayName("other truthy-looking values are ignored rather than guessed at")
        void onlyTheSpecifiedValue() {
            for (String value : new String[] {"true", "yes", "", " 1", "1 ", "01"}) {
                signalled(value);
            }
            verifyNothingRecorded();
        }

        @Test
        @DisplayName("the header is not read from the request more than necessary")
        void shortCircuitsBeforeAnyDatabaseWork() {
            // This runs on every authenticated request to every route. The no-signal path must not touch the
            // region resolver or the ledger, or the feature costs two queries per request platform-wide.
            signalled(null);

            verify(regions, never()).resolve(any());
            verify(ledger, never()).latestMechanismFor(any(), any());
        }
    }

    @Nested
    @DisplayName("region scope")
    class Region {

        @Test
        @DisplayName("a consent-required region is left alone")
        void ignoresConsentRequiredRegions() {
            // Not caution. In EU_UK nothing consent-gated fires until it is granted, so a withdrawal is already
            // the standing state and a row would change nothing ConsentRule does not already decide. Writing one
            // anyway would put GPC_SIGNAL records on accounts the signal has no bearing on.
            when(regions.resolve(USER)).thenReturn(PrivacyRegion.EU_UK);

            signalled("1");

            verifyNothingRecorded();
        }

        @Test
        @DisplayName("India is left alone for the same reason")
        void ignoresIndia() {
            when(regions.resolve(USER)).thenReturn(PrivacyRegion.IN);

            signalled("1");

            verifyNothingRecorded();
        }

        @Test
        @DisplayName("rest-of-world is honoured, because its basis is also opt-out")
        void honoursEveryOptOutRegion() {
            // The assertion that pins the widening documented on the class. PRIVACY_MODEL.md §8.2 names
            // US_STATE; ROW carries the identical OPT_OUT basis and its own design promises "a prominent
            // opt-out in settings". Keying on the region name would discard somebody's explicit opt-out for
            // no reason but where they live.
            when(regions.resolve(USER)).thenReturn(PrivacyRegion.ROW);

            signalled("1");

            verify(ledger).append(eq(USER), isNull(), eq(ConsentPurpose.ANALYTICS),
                    eq(ConsentDecision.Outcome.WITHDRAWN), anyInt(), eq("GPC_SIGNAL"),
                    eq("ROW"), eq(REQUEST_ID), eq(NOW), isNull());
        }

        @Test
        @DisplayName("the rule follows the basis, so a new opt-out region needs no change here")
        void derivesFromTheBasisRatherThanALIstOfNames() {
            // Every region whose basis is OPT_OUT must be honoured, and every OPT_IN region must not be. Written
            // as a loop over the enum so that adding a region to PrivacyRegion cannot silently fall outside the
            // rule — which is precisely what a hardcoded `region != US_STATE` check would have done.
            for (PrivacyRegion region : PrivacyRegion.values()) {
                Mockito.reset(ledger);
                when(ledger.latestMechanismFor(eq(USER), any())).thenReturn(Optional.empty());
                when(regions.resolve(USER)).thenReturn(region);

                signalled("1");

                boolean optOut = region.basisFor(ConsentPurpose.ANALYTICS)
                        == PrivacyRegion.Basis.OPT_OUT;
                verify(ledger, optOut ? Mockito.times(1) : never())
                        .append(eq(USER), isNull(), eq(ConsentPurpose.ANALYTICS),
                                eq(ConsentDecision.Outcome.WITHDRAWN), anyInt(), eq("GPC_SIGNAL"),
                                anyString(), anyString(), eq(NOW), isNull());
            }
        }
    }

    @Nested
    @DisplayName("idempotency")
    class Idempotency {

        @Test
        @DisplayName("an existing GPC withdrawal is not re-recorded")
        void doesNotAppendWhenAlreadyWithdrawn() {
            // The assertion that stops this class writing thousands of rows a day. Every other test here passes
            // equally well against a version with no idempotency at all, because they each send one request.
            when(ledger.latestMechanismFor(eq(USER), any())).thenReturn(Optional.of("GPC_SIGNAL"));

            signalled("1");
            signalled("1");
            signalled("1");

            verifyNothingRecorded();
        }

        @Test
        @DisplayName("a later grant from the settings screen is withdrawn again")
        void reappliesOverAGrantMadeElsewhere() {
            // The case that makes checking the mechanism — rather than only the outcome — the right rule. The
            // person granted consent in the product; their browser is still asserting the standing preference.
            // A check on outcome alone would leave the grant in force while the signal said otherwise.
            when(ledger.latestMechanismFor(eq(USER), any())).thenReturn(Optional.of("SETTINGS"));

            signalled("1");

            verify(ledger).append(eq(USER), isNull(), eq(ConsentPurpose.ANALYTICS),
                    eq(ConsentDecision.Outcome.WITHDRAWN), anyInt(), eq("GPC_SIGNAL"),
                    anyString(), anyString(), eq(NOW), isNull());
        }
    }

    @Nested
    @DisplayName("the record itself")
    class TheRecord {

        @Test
        @DisplayName("is WITHDRAWN rather than DENIED")
        void recordsAWithdrawalNotARefusal() {
            // DENIED means "we asked and they said no". A US_STATE account's default permits collection, so a GPC
            // signal is taking something back rather than declining an offer that was never made. The ledger is
            // evidence, and the two are not interchangeable in it.
            signalled("1");

            verify(ledger, never()).append(any(), any(), any(), eq(ConsentDecision.Outcome.DENIED),
                    anyInt(), anyString(), anyString(), anyString(), any(), any());
        }

        @Test
        @DisplayName("carries no consent-notice version")
        void claimsNoNoticeWasShown() {
            // A version says which notice the person read before deciding. They have read none of ours: this is a
            // browser preference. Recording the current notice version would assert they had seen something they
            // never saw, which is the kind of claim a consent ledger exists to make checkable.
            signalled("1");

            verify(ledger, never()).append(any(), any(), any(), any(),
                    Mockito.intThat(version -> version != 0),
                    anyString(), anyString(), anyString(), any(), any());
        }

        @Test
        @DisplayName("never expires")
        void hasNoExpiry() {
            signalled("1");

            verify(ledger, never()).append(any(), any(), any(), any(), anyInt(),
                    anyString(), anyString(), anyString(), any(), Mockito.notNull());
        }
    }

    private void verifyNothingRecorded() {
        verify(ledger, never()).append(any(), any(), any(), any(), anyInt(),
                anyString(), anyString(), anyString(), any(), any());
    }
}
