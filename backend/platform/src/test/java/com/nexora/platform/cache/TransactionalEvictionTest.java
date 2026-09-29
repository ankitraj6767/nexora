package com.nexora.platform.cache;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.List;
import java.util.UUID;
import java.util.function.LongSupplier;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;

/**
 * {@link TransactionalEviction} and {@link UnreadCounts}: evict now (loud or quiet) and again once the transaction
 * completes; read-through counts with the documented key shape.
 */
@DisplayName("cache: transactional eviction and unread counts")
class TransactionalEvictionTest {

    private static final UUID A = UUID.fromString("018f5b7c-0000-7000-8000-00000000000a");

    private final CachePort cache = Mockito.mock(CachePort.class);

    @AfterEach
    void clearSynchronization() {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.clearSynchronization();
        }
    }

    private static void completeTransaction() {
        List<TransactionSynchronization> registered = TransactionSynchronizationManager.getSynchronizations();
        registered.forEach(sync -> sync.afterCompletion(TransactionSynchronization.STATUS_COMMITTED));
    }

    @Test
    void evictsNowAndAgainAfterTheTransactionCompletes() {
        TransactionSynchronizationManager.initSynchronization();

        TransactionalEviction.evict(cache, CacheNamespace.PROFILE, CacheKey.of(A));
        verify(cache, times(1)).evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(A)));

        completeTransaction();
        verify(cache, times(2)).evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(A)));
    }

    @Test
    void aFailedLoudEvictionPropagatesSoTheWriteFails() {
        TransactionSynchronizationManager.initSynchronization();
        doThrow(new CachePort.CacheEvictionFailedException("down", null))
                .when(cache).evictAll(eq(CacheNamespace.PROFILE), any());

        assertThatThrownBy(() -> TransactionalEviction.evict(cache, CacheNamespace.PROFILE, CacheKey.of(A)))
                .isInstanceOf(CachePort.CacheEvictionFailedException.class);
        assertThat(TransactionSynchronizationManager.getSynchronizations()).isEmpty();
    }

    @Test
    void aQuietEvictionSwallowsTheFailureAndStillRepeatsAfterCompletion() {
        TransactionSynchronizationManager.initSynchronization();
        doThrow(new CachePort.CacheEvictionFailedException("down", null))
                .when(cache).evictAll(eq(CacheNamespace.UNREAD_COUNT), any());

        UnreadCounts.evictQuietly(cache, UnreadCounts.NOTIFICATIONS, List.of(A));
        completeTransaction();

        verify(cache, times(2)).evictAll(CacheNamespace.UNREAD_COUNT,
                List.of(CacheKey.of("notifications", A.toString())));
    }

    @Test
    void withoutATransactionOnlyTheImmediateEvictionRuns() {
        TransactionalEviction.evict(cache, CacheNamespace.PROFILE, CacheKey.of(A));
        verify(cache, times(1)).evictAll(CacheNamespace.PROFILE, List.of(CacheKey.of(A)));
    }

    @Test
    void anAbsentPortIsUncached() {
        LongSupplier loader = () -> 7L;
        assertThat(UnreadCounts.count(null, UnreadCounts.CONVERSATIONS, A, loader)).isEqualTo(7L);
        UnreadCounts.evict(null, UnreadCounts.CONVERSATIONS, List.of(A));
        verifyNoInteractions(cache);
    }

    @Test
    void unreadCountsReadThroughTheDocumentedKey() {
        InMemoryCache memory = new InMemoryCache(new com.fasterxml.jackson.databind.ObjectMapper(),
                java.time.Clock.systemUTC());
        int[] loads = {0};
        LongSupplier loader = () -> {
            loads[0]++;
            return 3L;
        };

        assertThat(UnreadCounts.count(memory, UnreadCounts.CONVERSATIONS, A, loader)).isEqualTo(3L);
        assertThat(UnreadCounts.count(memory, UnreadCounts.CONVERSATIONS, A, loader)).isEqualTo(3L);
        assertThat(loads[0]).isEqualTo(1);
        assertThat(memory.get(CacheNamespace.UNREAD_COUNT, CacheKey.of("conversations", A.toString()), Long.class))
                .contains(3L);
    }
}
