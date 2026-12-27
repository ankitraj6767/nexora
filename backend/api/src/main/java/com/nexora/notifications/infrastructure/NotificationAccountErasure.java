package com.nexora.notifications.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Erases notifications to and from the account, and its device tokens.
 *
 * <h2>Notifications the account caused are erased too</h2>
 * "@alex reacted to your post" sitting in somebody else's list after Alex has been erased is a record of Alex's
 * activity that outlives Alex's account. It is also unrenderable — the actor cannot be hydrated — so keeping it
 * buys a row that displays as a blank. Both {@code recipient_id} and {@code actor_id} go.
 *
 * <p>Deliveries are keyed by recipient rather than by notification id, so a delivery row for an erased
 * notification does not survive its parent. There is no foreign key between them by design (the notification table
 * is partitioned), which means the participant has to do what a cascade would.
 *
 * <h2>Pair budgets are dropped in both directions</h2>
 * A pair budget is a per-(actor, target) counter that exists to stop one person flooding another. Once one side of
 * the pair is gone the row cannot be consulted again, and it records that these two specific accounts interacted.
 *
 * <h2>Device tokens are the most sensitive row here</h2>
 * A push token identifies a physical device. It is deleted rather than expired, and it is deleted even though push
 * is not yet wired up — a token stored for a feature that has not shipped is still a device identifier.
 */
@Component
public class NotificationAccountErasure implements AccountErasure {

    private final TableEraser eraser;
    private final NotificationGroupStore groups;

    public NotificationAccountErasure(TableEraser eraser, NotificationGroupStore groups) {
        this.eraser = eraser;
        this.groups = groups;
    }

    @Override
    public String participantName() {
        return "notifications";
    }

    @Override
    public int order() {
        return ORDER_DERIVED;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of(
                "notifications_notification",
                "notifications_group",
                "notifications_group_actor",
                "notifications_pair_budget",
                "notifications_device_token",
                "notifications_delivery");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;

        // Deliveries first: no FK to the notification (the table is partitioned), so nothing cascades.
        removed += eraser.eraseBy("notifications_delivery", "recipient_id", userId);
        removed += eraser.eraseByAny("notifications_notification",
                List.of("recipient_id", "actor_id"), userId);
        removed += groups.eraseAccountContributions(userId);
        removed += eraser.eraseBy("notifications_group", "recipient_id", userId);
        removed += eraser.eraseByAny("notifications_pair_budget", List.of("actor_id", "target_id"), userId);
        removed += eraser.eraseBy("notifications_device_token", "user_id", userId);

        return Result.of(removed);
    }
}
