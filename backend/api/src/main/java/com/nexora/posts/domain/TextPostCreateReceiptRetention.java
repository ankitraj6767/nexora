package com.nexora.posts.domain;

import com.nexora.posts.infrastructure.TextPostCreateReceiptStore;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Clock;

/** Retain only the bounded key window; expired keys are refused even after their rows are gone. */
@Component
public class TextPostCreateReceiptRetention {
    private static final int BATCH = 500;
    private final TextPostCreateReceiptStore receipts;
    private final Clock clock;

    public TextPostCreateReceiptRetention(TextPostCreateReceiptStore receipts, Clock clock) {
        this.receipts = receipts;
        this.clock = clock;
    }

    @Scheduled(fixedDelayString = "${nexora.workers.text-create-receipt-retention-interval:PT1M}",
            initialDelayString = "${nexora.workers.text-create-receipt-retention-initial-delay:PT1M}")
    public void purgeExpired() {
        receipts.purgeExpired(clock.instant(), BATCH);
    }
}
