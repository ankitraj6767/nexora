package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.socialgraph.infrastructure.FollowRepository;
import com.nexora.socialgraph.infrastructure.FriendshipRepository;
import com.nexora.socialgraph.infrastructure.GraphKeyset;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Keyset paging on the graph lists: which query a cursor selects, what the tiebreak defaults to, and that the gates
 * still run before any of it.
 *
 * <h2>What this cannot check</h2>
 * The row-value comparison itself — {@code (created_at, other_id) < (:before, :beforeId)} — is PostgreSQL's, and
 * whether it is served by the V1038 indexes is the planner's. Neither is reachable without a database. What is
 * pinned here is everything around them that is application code: the dispatch between first and next page, the
 * timestamp-only meaning of a bare {@code before}, the caps, and the order in which the gates run.
 */
class GraphListKeysetTest {

    private static final UUID VIEWER = Uuid7.generate();
    private static final UUID TARGET = Uuid7.generate();
    private static final Instant BEFORE = Instant.parse("2026-09-19T12:00:00Z");

    // CALLS_REAL_METHODS so the repository's default dispatch methods run and the abstract queries are what gets
    // recorded — the dispatch is the thing under test.
    private final FollowRepository follows = Mockito.mock(FollowRepository.class, Mockito.CALLS_REAL_METHODS);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final RateLimiter rateLimiter = Mockito.mock(RateLimiter.class);
    private final GraphListService lists = new GraphListService(follows, privacy, accounts, rateLimiter);

    private final NexoraPrincipal viewer = principal(VIEWER);

    @Nested
    @DisplayName("followers")
    class Followers {

        @Test
        @DisplayName("no cursor reads the first page, capped at the default of 50")
        void firstPage() {
            allowAll();

            lists.followersOf(viewer, TARGET, null, null, 0);

            verify(follows).findFollowersFirstPage(TARGET, 50);
            verify(follows, never()).findFollowersBefore(any(), any(), any(), anyInt());
        }

        @Test
        @DisplayName("a bare `before` keeps its old meaning: strictly older, via the lowest possible tiebreak")
        void timestampOnlyCursor() {
            // The compatibility half. Older clients send only `before`, and meant "older than this row". With the
            // all-zero id the row comparison admits nothing at exactly `before`, so nothing is re-served.
            allowAll();

            lists.followersOf(viewer, TARGET, BEFORE, null, 20);

            verify(follows).findFollowersBefore(TARGET, BEFORE, GraphKeyset.LOWEST_ID, 20);
        }

        @Test
        @DisplayName("`before` with `beforeId` passes the tiebreak through untouched")
        void fullCursor() {
            allowAll();
            UUID lastUser = Uuid7.generate();

            lists.followersOf(viewer, TARGET, BEFORE, lastUser, 20);

            verify(follows).findFollowersBefore(TARGET, BEFORE, lastUser, 20);
        }

        @Test
        @DisplayName("a page never exceeds 100, whatever is asked for")
        void hardCap() {
            allowAll();

            lists.followersOf(viewer, TARGET, BEFORE, null, 10_000);

            verify(follows).findFollowersBefore(TARGET, BEFORE, GraphKeyset.LOWEST_ID, 100);
        }

        @Test
        @DisplayName("rows keep edge order and carry the edge's time as `since`; unresolved accounts are dropped")
        void hydration() {
            allowAll();
            UUID newer = Uuid7.generate();
            UUID gone = Uuid7.generate();
            UUID older = Uuid7.generate();
            Instant t1 = BEFORE.minusSeconds(10);
            Instant t2 = BEFORE.minusSeconds(20);
            Instant t3 = BEFORE.minusSeconds(30);
            when(follows.findFollowersBefore(eq(TARGET), eq(BEFORE), any(), anyInt())).thenReturn(List.of(
                    new FollowEntity(Uuid7.generate(), newer, TARGET, FollowEntity.State.ACTIVE, t1),
                    new FollowEntity(Uuid7.generate(), gone, TARGET, FollowEntity.State.ACTIVE, t2),
                    new FollowEntity(Uuid7.generate(), older, TARGET, FollowEntity.State.ACTIVE, t3)));
            when(accounts.findAllById(any())).thenReturn(List.of(account(older), account(newer)));

            List<SocialGraph.GraphMember> page = lists.followersOf(viewer, TARGET, BEFORE, null, 20);

            // The dropped row is why a short page is not the end: the client's next cursor is the last row it
            // received (`older`, t3), and the keyset is on the edge, so nothing between is skipped.
            assertThat(page).extracting(SocialGraph.GraphMember::userId).containsExactly(newer, older);
            assertThat(page).extracting(SocialGraph.GraphMember::since).containsExactly(t1, t3);
        }

        @Test
        @DisplayName("an invisible profile is USER_NOT_FOUND and no query runs")
        void profileGateFirst() {
            when(privacy.canViewProfile(viewer, TARGET)).thenReturn(PrivacyDecision.denyNotFound(
                    ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.BLOCK, "blocked"));

            assertThatThrownBy(() -> lists.followersOf(viewer, TARGET, BEFORE, null, 20))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.USER_NOT_FOUND);
            verify(follows, never()).findFollowersBefore(any(), any(), any(), anyInt());
            verify(follows, never()).findFollowersFirstPage(any(), anyInt());
        }

        @Test
        @DisplayName("a hidden list is FOLLOWERS_LIST_PRIVATE, not an empty page, and no query runs")
        void listGateSecond() {
            when(privacy.canViewProfile(viewer, TARGET)).thenReturn(PrivacyDecision.allow());
            when(privacy.canViewGraphList(viewer, TARGET, PrivacySetting.FOLLOWERS_LIST_VISIBILITY))
                    .thenReturn(PrivacyDecision.denyForbidden(ErrorCode.FOLLOWERS_LIST_PRIVATE,
                            PrivacyDecision.Rule.AUDIENCE, "list hidden"));

            assertThatThrownBy(() -> lists.followersOf(viewer, TARGET, BEFORE, null, 20))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.FOLLOWERS_LIST_PRIVATE);
            verify(follows, never()).findFollowersBefore(any(), any(), any(), anyInt());
        }
    }

    @Nested
    @DisplayName("following")
    class Following {

        @Test
        @DisplayName("dispatches on the cursor exactly as followers does")
        void dispatch() {
            allowAll();
            UUID lastUser = Uuid7.generate();

            lists.followingOf(viewer, TARGET, null, null, 30);
            lists.followingOf(viewer, TARGET, BEFORE, lastUser, 30);

            verify(follows).findFollowingFirstPage(TARGET, 30);
            verify(follows).findFollowingBefore(TARGET, BEFORE, lastUser, 30);
        }
    }

    @Nested
    @DisplayName("friends")
    class Friends {

        private final FriendshipRepository friendships =
                Mockito.mock(FriendshipRepository.class, Mockito.CALLS_REAL_METHODS);

        @Test
        @DisplayName("the repository dispatch mirrors the follow lists, including the timestamp-only default")
        void dispatch() {
            UUID lastUser = Uuid7.generate();

            friendships.findByUser(TARGET, null, null, 50);
            friendships.findByUser(TARGET, BEFORE, null, 50);
            friendships.findByUser(TARGET, BEFORE, lastUser, 50);

            verify(friendships).findByUserFirstPage(TARGET, 50);
            verify(friendships).findByUserBefore(TARGET, BEFORE, GraphKeyset.LOWEST_ID, 50);
            verify(friendships).findByUserBefore(TARGET, BEFORE, lastUser, 50);
        }
    }

    @Test
    @DisplayName("LOWEST_ID is the all-zero uuid, which PostgreSQL orders below every other")
    void lowestIdIsZero() {
        // PostgreSQL compares uuid bytewise and unsigned; the all-zero value is the minimum under that order. (Java's
        // UUID.compareTo is signed and disagrees for ids with the high bit set, which is why no ordering decision
        // here is made in Java.)
        assertThat(GraphKeyset.LOWEST_ID.getMostSignificantBits()).isZero();
        assertThat(GraphKeyset.LOWEST_ID.getLeastSignificantBits()).isZero();
        assertThat(GraphKeyset.idOrLowest(null)).isEqualTo(GraphKeyset.LOWEST_ID);
    }

    // ------------------------------------------------------------------ fixtures

    private void allowAll() {
        when(privacy.canViewProfile(any(), any())).thenReturn(PrivacyDecision.allow());
        when(privacy.canViewGraphList(any(), any(), any())).thenReturn(PrivacyDecision.allow());
    }

    private static AccountDirectory.Account account(UUID userId) {
        return new AccountDirectory.Account(userId, "h" + userId.toString().substring(0, 6), "Name",
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW",
                null, false, false);
    }

    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(userId, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
