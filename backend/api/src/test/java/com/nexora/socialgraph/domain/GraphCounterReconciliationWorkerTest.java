package com.nexora.socialgraph.domain;

import com.nexora.platform.id.Uuid7;
import com.nexora.socialgraph.infrastructure.GraphCounterStore;
import com.nexora.socialgraph.infrastructure.GraphCounterStore.Check;
import com.nexora.socialgraph.infrastructure.GraphCounterStore.Counters;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.PlatformTransactionManager;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Reconciliation reports drift and does not repair it unless the operator has asked (the admin-free repair path).
 */
@DisplayName("socialgraph: counter reconciliation reports drift")
class GraphCounterReconciliationWorkerTest {

    private final GraphCounterStore store = Mockito.mock(GraphCounterStore.class);
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final UUID healthy = Uuid7.generate();
    private final UUID drifted = Uuid7.generate();

    @SuppressWarnings("unchecked")
    private GraphCounterReconciliationWorker worker(boolean repair) {
        ObjectProvider<MeterRegistry> meters = Mockito.mock(ObjectProvider.class);
        when(meters.getIfAvailable()).thenReturn(registry);
        return new GraphCounterReconciliationWorker(store, Mockito.mock(PlatformTransactionManager.class), meters,
                repair);
    }

    private void slice() {
        when(store.slice(any(), anyInt())).thenReturn(List.of(
                new Check(healthy, true, new Counters(3, 1, 0), new Counters(3, 1, 0)),
                new Check(drifted, false, Counters.ZERO, new Counters(2, 0, 1))));
    }

    @Test
    @DisplayName("records each drifted counter, counts the finding, and repairs nothing by default")
    void reportsOnly() {
        slice();
        GraphCounterReconciliationWorker.PassResult result = worker(false).runPass();

        assertThat(result.checked()).isEqualTo(2);
        assertThat(result.drifted()).containsExactly(drifted);
        verify(store).recordDrift(any(), eq(drifted), eq("follower_count"), eq(0), eq(2));
        verify(store).recordDrift(any(), eq(drifted), eq("friend_count"), eq(0), eq(1));
        verify(store, never()).recordDrift(any(), eq(drifted), eq("following_count"), anyInt(), anyInt());
        verify(store, never()).recordDrift(any(), eq(healthy), any(), anyInt(), anyInt());
        verify(store, never()).repair(any());
        assertThat(registry.counter("nexora_graph_counter_reconciliation_total", "outcome", "drifted").count())
                .isEqualTo(1.0);
    }

    @Test
    @DisplayName("repair mode still reports, then repairs exactly what it reported")
    void repairMode() {
        slice();
        GraphCounterReconciliationWorker.PassResult result = worker(true).runPass();

        assertThat(result.repaired()).isEqualTo(1);
        verify(store).recordDrift(any(), eq(drifted), eq("follower_count"), eq(0), eq(2));
        verify(store).repair(drifted);
        verify(store, never()).repair(healthy);
    }

    @Test
    @DisplayName("a full slice advances the cursor; a short one wraps to the start")
    void cursor() {
        GraphCounterReconciliationWorker worker = worker(false);
        slice();
        worker.runPass();
        worker.runPass();
        // Two checks is short of a full slice, so each pass restarts from the beginning.
        verify(store, Mockito.times(2)).slice(eq(null), eq(GraphCounterReconciliationWorker.ACCOUNTS_PER_PASS));
    }
}
