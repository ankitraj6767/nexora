package com.nexora.moderation.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("moderation retention worker")
class ModerationRetentionWorkerTest {

    private final JdbcTemplate jdbc = Mockito.mock(JdbcTemplate.class);
    private final PlatformTransactionManager transactions = Mockito.mock(PlatformTransactionManager.class);
    private final Clock clock = Clock.fixed(Instant.parse("2026-12-23T00:00:00Z"), ZoneOffset.UTC);

    @SuppressWarnings("unchecked")
    private final ObjectProvider<io.micrometer.core.instrument.MeterRegistry> meters =
            Mockito.mock(ObjectProvider.class);

    private final ModerationRetentionWorker worker =
            new ModerationRetentionWorker(jdbc, transactions, clock, meters);

    ModerationRetentionWorkerTest() {
        when(transactions.getTransaction(any(TransactionDefinition.class)))
                .thenReturn(Mockito.mock(TransactionStatus.class));
    }

    @Test
    void aPassThatDeletesNothingWritesNoAuditRow() {
        when(jdbc.queryForObject(anyString(), eq(Integer.class), eq(ModerationRetentionWorker.BATCH)))
                .thenReturn(0);

        worker.purgeExpired();

        verify(jdbc, never()).update(anyString(), any(), any(), any(), anyInt());
    }

    @Test
    void aSecondPassIsIdempotentAndTheFirstIsAudited() {
        when(jdbc.queryForObject(anyString(), eq(Integer.class), eq(ModerationRetentionWorker.BATCH)))
                .thenReturn(4)
                .thenReturn(0);

        worker.purgeExpired();
        worker.purgeExpired();

        verify(jdbc, times(1)).update(anyString(), any(), any(), any(), eq(4));
    }
}
