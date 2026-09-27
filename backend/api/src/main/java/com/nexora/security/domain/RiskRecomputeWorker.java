package com.nexora.security.domain;

import com.nexora.security.infrastructure.AccountRiskStore;
import com.nexora.security.infrastructure.SecuritySignalStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.util.List;
import java.util.UUID;

/**
 * Keeps {@code security_account_risk} current.
 *
 * <p>Two sources of work. <b>Events</b>: the signal sink marks an account stale when it records a signal about it,
 * and this drains those rows every {@code nexora.risk.recompute.interval}. <b>Time</b>: signals age out of the window
 * and strikes decay without any event happening, so an assessment older than {@code refresh-age} is recomputed on
 * the hourly pass. The hourly pass also lapses expired staff overrides and purges expired signal rows.
 *
 * <p>Each account is scored in its own transaction ({@link AccountRiskService#recompute} is
 * {@code @Transactional} and is called through the proxy), so one bad row cannot stall the queue.
 */
@Component
public class RiskRecomputeWorker {

    private static final Logger log = LoggerFactory.getLogger(RiskRecomputeWorker.class);

    private final AccountRiskStore store;
    private final SecuritySignalStore signals;
    private final AccountRiskService risk;
    private final RiskProperties config;
    private final TransactionTemplate tx;
    private final Clock clock;

    public RiskRecomputeWorker(AccountRiskStore store, SecuritySignalStore signals, AccountRiskService risk,
                               RiskProperties config, TransactionTemplate tx, Clock clock) {
        this.store = store;
        this.signals = signals;
        this.risk = risk;
        this.config = config;
        this.tx = tx;
        this.clock = clock;
    }

    @Scheduled(fixedDelayString = "${nexora.risk.recompute.interval:PT15S}",
            initialDelayString = "${nexora.risk.recompute.initial-delay:PT20S}")
    public void drainStale() {
        List<UUID> batch;
        try {
            batch = store.staleBatch(config.recompute().batchSize());
        } catch (RuntimeException e) {
            log.warn("Risk recompute could not read its queue: {}", e.getMessage());
            return;
        }
        scoreAll(batch);
    }

    @Scheduled(fixedDelayString = "${nexora.risk.recompute.refresh-interval:PT1H}",
            initialDelayString = "${nexora.risk.recompute.refresh-initial-delay:PT5M}")
    public void refreshAged() {
        try {
            scoreAll(store.agedBatch(clock.instant().minus(config.recompute().refreshAge()),
                    config.recompute().batchSize()));
            risk.expireOverrides(config.recompute().batchSize());
            Integer purged = tx.execute(status -> signals.purgeExpired(clock.instant()));
            if (purged != null && purged > 0) {
                log.info("Purged {} expired security signal(s)", purged);
            }
        } catch (RuntimeException e) {
            log.warn("Risk refresh pass failed: {}", e.getMessage());
        }
    }

    private void scoreAll(List<UUID> batch) {
        for (UUID userId : batch) {
            try {
                risk.recompute(userId);
            } catch (RuntimeException e) {
                log.warn("Risk recompute failed for {}: {}", userId, e.getMessage());
            }
        }
    }
}
