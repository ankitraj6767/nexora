package com.nexora.posts.domain;

import com.nexora.platform.id.Uuid7;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Set;
import java.util.UUID;

import static com.nexora.posts.domain.CommunityModerationRouter.Route;
import static com.nexora.posts.domain.CommunityModerationRouter.route;
import static org.assertj.core.api.Assertions.assertThat;

/** Whether a held community post can be decided by anybody, and what its author may be told. */
@DisplayName("posts: community review routing across blocks")
class CommunityModerationRouterTest {

    private static final UUID OWNER = Uuid7.generate();
    private static final UUID MOD_A = Uuid7.generate();
    private static final UUID MOD_B = Uuid7.generate();
    private static final int LIMIT = CommunityModerationRouter.MODERATORS_CHECKED;

    @Test
    @DisplayName("one moderator outside a block is enough to review")
    void oneFreeModerator() {
        assertThat(route(List.of(OWNER, MOD_A, MOD_B), Set.of(OWNER, MOD_A), Set.of(OWNER, MOD_A), LIMIT))
                .isEqualTo(Route.REVIEWABLE);
        assertThat(route(List.of(OWNER), Set.of(), Set.of(), LIMIT)).isEqualTo(Route.REVIEWABLE);
    }

    @Test
    @DisplayName("every moderator blocked by the author: stuck, and the author may be told")
    void authorBlockedAll() {
        Route r = route(List.of(OWNER, MOD_A), Set.of(OWNER, MOD_A), Set.of(OWNER, MOD_A), LIMIT);
        assertThat(r).isEqualTo(Route.AUTHOR_BLOCKED_ALL);
        assertThat(r.stuck()).isTrue();
    }

    @Test
    @DisplayName("stuck because a moderator blocked the author: not surfaced, it would reveal their block")
    void moderatorBlockedAuthor() {
        // OWNER blocked the author; the author blocked MOD_A.
        Route r = route(List.of(OWNER, MOD_A), Set.of(OWNER, MOD_A), Set.of(MOD_A), LIMIT);
        assertThat(r).isEqualTo(Route.UNREVIEWABLE);
        assertThat(r.stuck()).isTrue();
    }

    @Test
    @DisplayName("a full, possibly truncated list is treated as reviewable; an empty one as stuck but unsurfaced")
    void bounds() {
        assertThat(route(List.of(OWNER, MOD_A), Set.of(OWNER, MOD_A), Set.of(OWNER, MOD_A), 2))
                .isEqualTo(Route.REVIEWABLE);
        assertThat(route(List.of(), Set.of(), Set.of(), LIMIT)).isEqualTo(Route.UNREVIEWABLE);
        assertThat(route(null, null, null, LIMIT)).isEqualTo(Route.UNREVIEWABLE);
        assertThat(Route.REVIEWABLE.stuck()).isFalse();
    }
}
