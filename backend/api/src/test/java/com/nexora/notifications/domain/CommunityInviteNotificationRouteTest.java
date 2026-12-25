package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import org.junit.jupiter.api.Test;
import java.util.UUID;
import static org.assertj.core.api.Assertions.assertThat;

class CommunityInviteNotificationRouteTest {
    @Test void notificationOpensOwnInviteInboxIndependentOfPrivateTargetOrMissingTarget() {
        UUID fixtureCommunity = UUID.randomUUID();
        assertThat(NotificationCopy.path(NotificationCategory.COMMUNITY_INVITE, "COMMUNITY", fixtureCommunity))
                .isEqualTo("/communities/invites");
        assertThat(NotificationCopy.path(NotificationCategory.COMMUNITY_INVITE, null, null))
                .isEqualTo("/communities/invites");
        assertThat(NotificationCopy.of(NotificationCategory.COMMUNITY_INVITE, "Synthetic Actor",
                "GENERIC", "en", "Nexora", "COMMUNITY", fixtureCommunity).path())
                .isEqualTo("/communities/invites");
    }

    @Test void otherRequestDestinationsRemainUnchanged() {
        assertThat(NotificationCopy.path(NotificationCategory.FRIEND_REQUEST, "USER", UUID.randomUUID()))
                .isEqualTo("/requests");
        assertThat(NotificationCopy.path(NotificationCategory.EVENT_INVITE, "EVENT", null))
                .isEqualTo("/events");
    }
}
