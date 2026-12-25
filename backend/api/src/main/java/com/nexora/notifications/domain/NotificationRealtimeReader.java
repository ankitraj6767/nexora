package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationRealtimeRead;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.socialgraph.api.SocialGraph;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/** The caller's user-channel authorization is checked at the gateway; ownership and block are rechecked here. */
@Service
public class NotificationRealtimeReader implements NotificationRealtimeRead {
    private final NotificationRepository repository;
    private final SocialGraph graph;
    private final NotificationUnreadCounter counter;

    public NotificationRealtimeReader(NotificationRepository repository, SocialGraph graph,
                                      NotificationUnreadCounter counter) {
        this.repository = repository;
        this.graph = graph;
        this.counter = counter;
    }

    @Override
    @Transactional
    public Optional<Receipt> receipt(UUID recipientId, UUID notificationId) {
        return repository.findOwned(notificationId, recipientId)
                .filter(row -> recipientId.equals(row.getRecipientId()) && notificationId.equals(row.getId()))
                .filter(row -> row.getActorId() == null || !graph.blockedEitherWay(recipientId, row.getActorId()))
                .flatMap(row -> {
                    Long unread = null;
                    try { unread = counter.fresh(recipientId); }
                    catch (RuntimeException unavailable) {
                        // The row is still authorized. Preserve the event (especially system alerts), but
                        // don't substitute raw or zero count when the aggregate could not be checked.
                    }
                    // The aggregate can take time. A block committed during that separate read must
                    // suppress the receipt, not just lower its unread badge.
                    if (row.getActorId() != null && graph.blockedEitherWay(recipientId, row.getActorId())) {
                        return Optional.empty();
                    }
                    return Optional.of(new Receipt(row.getId(), row.getCategory().name(), unread));
                });
    }
}
