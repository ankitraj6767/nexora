package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.infrastructure.CloseFriendRepository;
import com.nexora.socialgraph.infrastructure.GraphKeyset;
import com.nexora.socialgraph.infrastructure.MuteRepository;
import com.nexora.socialgraph.infrastructure.RestrictRepository;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The caller's own muted, restricted and close-friends lists: cursor dispatch, caps, that the owner is always the
 * caller, and that a row the caller may not name is kept rather than dropped.
 *
 * <p>The row-value comparison and whether V1059's indexes serve it are PostgreSQL's and are not reachable here —
 * the same boundary {@link GraphListKeysetTest} draws.
 */
class OwnGraphListServiceTest {

    private static final UUID VIEWER = Uuid7.generate();
    private static final Instant NOW = Instant.parse("2026-10-01T09:00:00Z");
    private static final Instant BEFORE = Instant.parse("2026-09-19T12:00:00Z");

    // CALLS_REAL_METHODS so the repositories' default dispatch methods run and the abstract queries are recorded.
    private final MuteRepository mutes = Mockito.mock(MuteRepository.class, Mockito.CALLS_REAL_METHODS);
    private final RestrictRepository restricts = Mockito.mock(RestrictRepository.class, Mockito.CALLS_REAL_METHODS);
    private final CloseFriendRepository closeFriends =
            Mockito.mock(CloseFriendRepository.class, Mockito.CALLS_REAL_METHODS);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final OwnGraphListService lists = new OwnGraphListService(mutes, restricts, closeFriends, accounts,
            privacy, Clock.fixed(NOW, ZoneOffset.UTC));

    private final NexoraPrincipal viewer = principal(VIEWER);

    @Nested
    @DisplayName("cursor dispatch")
    class Dispatch {

        @Test
        @DisplayName("no cursor reads the first page of the caller's own rows, at the default of 50")
        void firstPage() {
            lists.mutedAccounts(viewer, null, null, 0);
            lists.restrictedAccounts(viewer, null, null, 0);
            lists.closeFriends(viewer, null, null, 0);

            verify(mutes).findUserMutesFirstPage(VIEWER, NOW, 50);
            verify(restricts).findByOwnerFirstPage(VIEWER, 50);
            verify(closeFriends).findByOwnerFirstPage(VIEWER, 50);
            verify(mutes, never()).findUserMutesBefore(any(), any(), any(), any(), anyInt());
        }

        @Test
        @DisplayName("a bare `before` means strictly older, via the lowest possible tiebreak")
        void timestampOnly() {
            lists.mutedAccounts(viewer, BEFORE, null, 20);
            lists.restrictedAccounts(viewer, BEFORE, null, 20);
            lists.closeFriends(viewer, BEFORE, null, 20);

            verify(mutes).findUserMutesBefore(VIEWER, NOW, BEFORE, GraphKeyset.LOWEST_ID, 20);
            verify(restricts).findByOwnerBefore(VIEWER, BEFORE, GraphKeyset.LOWEST_ID, 20);
            verify(closeFriends).findByOwnerBefore(VIEWER, BEFORE, GraphKeyset.LOWEST_ID, 20);
        }

        @Test
        @DisplayName("`before` with `beforeId` passes the tiebreak through, and a page never exceeds 100")
        void fullCursorAndCap() {
            UUID last = Uuid7.generate();

            lists.mutedAccounts(viewer, BEFORE, last, 10_000);
            lists.closeFriends(viewer, BEFORE, last, 30);

            verify(mutes).findUserMutesBefore(VIEWER, NOW, BEFORE, last, 100);
            verify(closeFriends).findByOwnerBefore(VIEWER, BEFORE, last, 30);
        }
    }

    @Nested
    @DisplayName("hydration")
    class Hydration {

        @Test
        @DisplayName("mutes keep order, scope and expiry; a withheld account keeps its row with no name")
        void mutesKeepRows() {
            UUID visible = Uuid7.generate();
            UUID blockedMe = Uuid7.generate();
            Instant expiry = NOW.plusSeconds(86_400);
            when(mutes.findUserMutesFirstPage(eq(VIEWER), eq(NOW), anyInt())).thenReturn(List.of(
                    MuteEntity.ofUser(Uuid7.generate(), VIEWER, visible, MuteEntity.Scope.FEED, expiry,
                            BEFORE.minusSeconds(10)),
                    MuteEntity.ofUser(Uuid7.generate(), VIEWER, blockedMe, MuteEntity.Scope.ALL, null,
                            BEFORE.minusSeconds(20))));
            when(privacy.canViewProfileBatch(eq(viewer), any())).thenReturn(Map.of(
                    visible, PrivacyDecision.allow(),
                    blockedMe, PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                            PrivacyDecision.Rule.BLOCK, "blocked")));
            when(accounts.findAllById(List.of(visible))).thenReturn(List.of(account(visible)));

            List<OwnGraphListService.MutedAccount> page = lists.mutedAccounts(viewer, null, null, 50);

            assertThat(page).extracting(OwnGraphListService.MutedAccount::userId)
                    .containsExactly(visible, blockedMe);
            assertThat(page.get(0).handle()).isEqualTo(handleOf(visible));
            assertThat(page.get(0).scope()).isEqualTo(MuteEntity.Scope.FEED);
            assertThat(page.get(0).expiresAt()).isEqualTo(expiry);
            // Kept, so it can still be unmuted; nameless, so the list re-identifies nobody.
            assertThat(page.get(1).handle()).isNull();
            assertThat(page.get(1).displayName()).isNull();
            assertThat(page.get(1).expiresAt()).isNull();
        }

        @Test
        @DisplayName("an account the directory no longer resolves is kept, unnamed")
        void unresolvedKept() {
            UUID gone = Uuid7.generate();
            when(restricts.findByOwnerFirstPage(eq(VIEWER), anyInt()))
                    .thenReturn(List.of(new RestrictEntity(VIEWER, gone, BEFORE)));
            when(privacy.canViewProfileBatch(eq(viewer), any())).thenReturn(Map.of(gone, PrivacyDecision.allow()));
            when(accounts.findAllById(any())).thenReturn(List.of());

            List<OwnGraphListService.ListedAccount> page = lists.restrictedAccounts(viewer, null, null, 50);

            assertThat(page).singleElement().satisfies(row -> {
                assertThat(row.userId()).isEqualTo(gone);
                assertThat(row.handle()).isNull();
                assertThat(row.since()).isEqualTo(BEFORE);
            });
        }

        @Test
        @DisplayName("an empty page asks neither privacy nor the directory")
        void emptyPage() {
            assertThat(lists.closeFriends(viewer, null, null, 50)).isEmpty();

            verify(privacy, never()).canViewProfileBatch(any(), any());
            verify(accounts, never()).findAllById(any());
        }
    }

    // ------------------------------------------------------------------ fixtures

    private static String handleOf(UUID userId) {
        return "h" + userId.toString().substring(0, 6);
    }

    private static AccountDirectory.Account account(UUID userId) {
        return new AccountDirectory.Account(userId, handleOf(userId), "Name",
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "ROW",
                null, false, false);
    }

    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(userId, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
