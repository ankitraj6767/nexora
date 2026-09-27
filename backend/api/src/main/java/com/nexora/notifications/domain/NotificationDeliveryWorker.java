package com.nexora.notifications.domain;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.UUID;

/**
 * Drains the push and email queue.
 *
 * <p>Claim, then send each in its own transaction: the claim commits quickly and releases its row locks, so a
 * provider round trip never holds a lock, and one malformed row cannot roll back the others.
 */
@Component
@ConditionalOnProperty(name = "nexora.notifications.delivery.enabled", matchIfMissing = true)
public class NotificationDeliveryWorker {

    private static final Logger log = LoggerFactory.getLogger(NotificationDeliveryWorker.class);
    private static final int BATCH = 50;

    private final NotificationDeliveryService deliveries;

    public NotificationDeliveryWorker(NotificationDeliveryService deliveries) {
        this.deliveries = deliveries;
    }

    @Scheduled(fixedDelayString = "${nexora.notifications.delivery.interval-ms:2000}",
            initialDelayString = "${nexora.notifications.delivery.initial-delay-ms:5000}")
    public void drain() {
        List<UUID> claimed;
        try {
            claimed = deliveries.claim(BATCH);
        } catch (RuntimeException e) {
            log.warn("Could not claim notification deliveries: {}", e.toString());
            return;
        }
        for (UUID id : claimed) {
            try {
                deliveries.process(id);
            } catch (RuntimeException e) {
                // The lease expires and the row is picked up again; nothing to do here but say so.
                log.warn("Delivery {} failed to process: {}", id, e.toString());
            }
        }
    }

    @Scheduled(fixedDelayString = "${nexora.notifications.delivery.retention-interval-ms:3600000}",
            initialDelayString = "${nexora.notifications.delivery.retention-initial-delay-ms:600000}")
    public void purge() {
        try {
            int removed = deliveries.purgeOld();
            if (removed > 0) {
                log.info("Removed {} finished notification deliveries older than 30 days", removed);
            }
        } catch (RuntimeException e) {
            log.warn("Delivery retention sweep failed: {}", e.toString());
        }
    }
}
