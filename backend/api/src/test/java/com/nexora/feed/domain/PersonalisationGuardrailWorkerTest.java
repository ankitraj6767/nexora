package com.nexora.feed.domain;

import com.nexora.feed.infrastructure.FeedExperimentStore;
import com.nexora.featureflags.api.FlagAutomation;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** What the guardrail worker does with a decision: turn the flag off once, audited, and re-arm when it is restored. */
class PersonalisationGuardrailWorkerTest {

    private static final Instant NOW = PropertiesFixture.fixedNow();
    private static final LocalDate TODAY = LocalDate.ofInstant(NOW, ZoneOffset.UTC);
    private static final String FLAG = FeedPersonalisationProperties.DEFAULT_FLAG;

    private final FeedExperimentStore store = mock(FeedExperimentStore.class);
    private final FlagAutomation flags = mock(FlagAutomation.class);

    private PersonalisationGuardrailWorker worker() {
        FeedPersonalisationProperties properties = new FeedPersonalisationProperties(true, FLAG, null,
                new FeedPersonalisationProperties.Guardrail(true, Duration.ofDays(3), 1_000, 0.2, 10));
        @SuppressWarnings("unchecked")
        ObjectProvider<io.micrometer.core.instrument.MeterRegistry> meters = mock(ObjectProvider.class);
        return new PersonalisationGuardrailWorker(store, flags, properties, new NoopTransactions(),
                Clock.fixed(NOW, ZoneOffset.UTC), meters);
    }

    private static FeedExperimentService.GuardrailState state(String state, LocalDate armedFrom, Instant trippedAt) {
        return new FeedExperimentService.GuardrailState(FLAG, state, armedFrom, null, null, 0, 0, 0, 0, null, null,
                trippedAt, null);
    }

    private void flagOn(boolean on) {
        when(flags.state(FLAG)).thenReturn(Optional.of(new FlagAutomation.FlagState(FLAG, "EXPERIMENT", on, 50)));
    }

    private void totals(long ci, long cn, long ti, long tn) {
        when(store.totals(any(), any())).thenReturn(Map.of(
                RankingVariant.CONTROL, new GuardrailDecision.Arm(ci, cn),
                RankingVariant.TREATMENT, new GuardrailDecision.Arm(ti, tn)));
    }

    @Test
    @DisplayName("a regression turns the flag off through FlagAutomation with the rule and evidence, and trips the row")
    void trips() {
        when(store.lockGuardrail(FLAG, TODAY)).thenReturn(state("ARMED", TODAY.minusDays(10), null));
        flagOn(true);
        totals(10_000, 100, 10_000, 200);
        when(flags.disableAutomatically(eq(FLAG), anyString(), anyString(), anyMap())).thenReturn(true);

        assertThat(worker().evaluateOnce()).isEqualTo("REGRESSION");

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> evidence = ArgumentCaptor.forClass(Map.class);
        verify(flags).disableAutomatically(eq(FLAG), eq(PersonalisationGuardrailWorker.RULE), anyString(),
                evidence.capture());
        assertThat(evidence.getValue()).containsEntry("treatmentNegative", 200L).containsEntry("controlImpressions",
                10_000L);
        // The window is the configured three days, not the arming date ten days back.
        verify(store).totals(TODAY.minusDays(2), TODAY);
        verify(store).recordEvaluation(eq(FLAG), eq(NOW), eq("REGRESSION"), any(), any(), any(), eq(true));
    }

    @Test
    @DisplayName("within threshold: evaluated and recorded, the flag untouched")
    void within() {
        when(store.lockGuardrail(FLAG, TODAY)).thenReturn(state("ARMED", TODAY, null));
        flagOn(true);
        totals(10_000, 100, 10_000, 105);

        assertThat(worker().evaluateOnce()).isEqualTo("WITHIN_THRESHOLD");
        verify(flags, never()).disableAutomatically(any(), any(), any(), any());
        verify(store).recordEvaluation(eq(FLAG), eq(NOW), eq("WITHIN_THRESHOLD"), any(), any(), any(), eq(false));
    }

    @Test
    @DisplayName("the flag already off: nothing compared, the last comparison kept")
    void flagOff() {
        when(store.lockGuardrail(FLAG, TODAY)).thenReturn(state("TRIPPED", TODAY, NOW.minusSeconds(60)));
        flagOn(false);

        assertThat(worker().evaluateOnce()).isEqualTo("FLAG_OFF");
        verify(store).recordIdle(FLAG, NOW, "FLAG_OFF");
        verify(store, never()).totals(any(), any());
        verify(store, never()).recordEvaluation(any(), any(), any(), any(), any(), any(), anyBoolean());
    }

    @Test
    @DisplayName("an operator restoring a tripped flag re-arms it from the day after the trip")
    void rearmsAfterRestore() {
        when(store.lockGuardrail(FLAG, TODAY)).thenReturn(state("TRIPPED", TODAY.minusDays(5), NOW.minusSeconds(60)));
        flagOn(true);

        assertThat(worker().evaluateOnce()).isEqualTo("INSUFFICIENT_DATA");
        verify(store).rearm(FLAG, TODAY.plusDays(1));
        // The data that tripped it (today's) is not re-read: the window starts after the trip.
        verify(store, never()).totals(any(), any());
        verify(flags, never()).disableAutomatically(any(), any(), any(), any());
    }

    @Test
    @DisplayName("an arming date inside the window clips it")
    void armingClipsWindow() {
        when(store.lockGuardrail(FLAG, TODAY)).thenReturn(state("ARMED", TODAY.minusDays(1), null));
        flagOn(true);
        totals(0, 0, 0, 0);

        worker().evaluateOnce();
        verify(store).totals(TODAY.minusDays(1), TODAY);
    }

    @Test
    @DisplayName("a missing flag is recorded, not an error")
    void missingFlag() {
        when(store.lockGuardrail(FLAG, TODAY)).thenReturn(state("ARMED", TODAY, null));
        when(flags.state(FLAG)).thenReturn(Optional.empty());

        assertThat(worker().evaluateOnce()).isEqualTo("FLAG_MISSING");
    }

    @Test
    @DisplayName("the experiment switched off in config: the worker does not evaluate at all")
    void disabled() {
        FeedPersonalisationProperties off = FeedPersonalisationProperties.defaults();
        @SuppressWarnings("unchecked")
        ObjectProvider<io.micrometer.core.instrument.MeterRegistry> meters = mock(ObjectProvider.class);
        new PersonalisationGuardrailWorker(store, flags, off, new NoopTransactions(),
                Clock.fixed(NOW, ZoneOffset.UTC), meters).evaluate();
        verify(store, never()).lockGuardrail(any(), any());
    }

    private static final class NoopTransactions implements PlatformTransactionManager {
        @Override
        public TransactionStatus getTransaction(TransactionDefinition definition) {
            return new SimpleTransactionStatus(true);
        }

        @Override
        public void commit(TransactionStatus status) {
        }

        @Override
        public void rollback(TransactionStatus status) {
        }
    }
}
