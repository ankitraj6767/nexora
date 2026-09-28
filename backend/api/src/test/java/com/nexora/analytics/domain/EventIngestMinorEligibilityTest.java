package com.nexora.analytics.domain;

import com.nexora.analytics.api.AnalyticsEventName;
import com.nexora.analytics.api.EventEnvelope;
import com.nexora.analytics.api.IngestResult;
import com.nexora.analytics.infrastructure.AnalyticsEventStore;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.TelemetryConsent;
import com.nexora.testing.PropertiesFixture;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * {@code EventIngestService} enforces the per-event {@code MINOR_13_17} flag even when the account has consented.
 */
@DisplayName("analytics ingest: MINOR_13_17 eligibility")
class EventIngestMinorEligibilityTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");

    private final AnalyticsEventStore store = Mockito.mock(AnalyticsEventStore.class);
    private final TelemetryConsent consent = Mockito.mock(TelemetryConsent.class);

    @SuppressWarnings("unchecked")
    private final EventIngestService ingest = new EventIngestService(store, consent,
            new PropertyDenyList(new SimpleMeterRegistry()), new ActorKeyDeriver(PropertiesFixture.defaults()),
            Mockito.mock(ActorKeyLinker.class),
            Mockito.mock(RateLimiter.class), Clock.fixed(NOW, ZoneOffset.UTC), Mockito.mock(ObjectProvider.class));

    EventIngestMinorEligibilityTest() {
        // Consent granted: the flag must narrow what consent alone would let through.
        when(consent.verify(any(java.util.UUID.class), any())).thenReturn(
                TelemetryConsent.Verdict.permit(TelemetryConsent.Reason.GRANTED_EXPLICITLY, null));
        when(store.append(anyList())).thenAnswer(invocation -> ((List<?>) invocation.getArgument(0)).size());
    }

    private static NexoraPrincipal principal(NexoraPrincipal.AgeBand band) {
        return new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0, band, Set.of("pwd"),
                null, null, "en", "IN");
    }

    private static EventEnvelope event(AnalyticsEventName name) {
        return new EventEnvelope(Uuid7.generate(), name.wireName(), 1, NOW.minusSeconds(60), null, null, null,
                Map.of(), Map.of());
    }

    @Test
    @DisplayName("a consenting 13-17 account: N and the declared R subset are kept, other R events are dropped")
    void minorGetsTheSubset() {
        IngestResult result = ingest.accept(principal(NexoraPrincipal.AgeBand.MINOR_13_17), List.of(
                event(AnalyticsEventName.APP_OPENED),            // N
                event(AnalyticsEventName.MEDIA_UPLOAD_COMPLETED), // R, eligible
                event(AnalyticsEventName.SESSION_STARTED),       // R, eligible
                event(AnalyticsEventName.FEED_IMPRESSION),       // R, a personalisation input
                event(AnalyticsEventName.PROFILE_VIEWED),        // R
                event(AnalyticsEventName.SEARCH_PERFORMED)));    // R

        assertThat(result.accepted()).isEqualTo(3);
        assertThat(result.dropped()).containsEntry("minor_ineligible", 3);

        @SuppressWarnings("unchecked")
        ArgumentCaptor<List<AnalyticsEventStore.Row>> rows = ArgumentCaptor.forClass(List.class);
        verify(store).append(rows.capture());
        assertThat(rows.getValue()).extracting(AnalyticsEventStore.Row::name).containsExactly(
                "app_opened", "media_upload_completed", "session_started");
    }

    @Test
    @DisplayName("an adult with the same consent keeps everything")
    void adultKeepsEverything() {
        IngestResult result = ingest.accept(principal(NexoraPrincipal.AgeBand.ADULT_18_PLUS), List.of(
                event(AnalyticsEventName.FEED_IMPRESSION),
                event(AnalyticsEventName.PROFILE_VIEWED)));

        assertThat(result.accepted()).isEqualTo(2);
        assertThat(result.dropped()).doesNotContainKey("minor_ineligible");
    }
}
