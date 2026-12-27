package com.nexora.notifications.domain;

import com.nexora.notifications.infrastructure.NotificationGroupStore;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;

/** Bounded retention of derived grouping metadata; retained base tray records remain independent. */
@Component
public class NotificationGroupRetentionWorker {
    private final NotificationGroupStore groups;
    private final Clock clock;

    public NotificationGroupRetentionWorker(NotificationGroupStore groups, Clock clock) {
        this.groups = groups;
        this.clock = clock;
    }

    @Transactional
    @Scheduled(fixedDelayString = "${nexora.notifications.group.retention-interval-ms:3600000}",
            initialDelayString = "${nexora.notifications.group.retention-initial-delay-ms:600000}")
    public void prune() {
        groups.pruneExpired(clock.instant(), 500);
    }
}
