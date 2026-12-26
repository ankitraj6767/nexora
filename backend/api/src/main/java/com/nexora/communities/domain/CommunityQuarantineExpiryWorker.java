package com.nexora.communities.domain;

import com.nexora.communities.infrastructure.CommunityQuarantineStore;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;

/** Bounded cleanup; read-time expiry does not depend on worker latency or on enabling new decisions. */
@Component
public class CommunityQuarantineExpiryWorker {
    private static final int BATCH = 500;
    private final CommunityQuarantineStore store;
    private final Clock clock;

    public CommunityQuarantineExpiryWorker(CommunityQuarantineStore store, Clock clock) {
        this.store = store;
        this.clock = clock;
    }

    @Scheduled(fixedDelayString = "${nexora.workers.community-quarantine-expiry-interval:PT1M}",
            initialDelayString = "${nexora.workers.community-quarantine-expiry-initial-delay:PT1M}")
    @Transactional
    public void expireDue() {
        store.expireDue(clock.instant(), BATCH);
    }
}
