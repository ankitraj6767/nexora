package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;
import org.springframework.data.domain.Limit;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * The profile Communities tab: gate order, the owner/viewer query split, keyset dispatch and the cursor round trip.
 *
 * <p>The visibility predicate itself — PUBLIC, RESTRICTED-if-shared, never PRIVATE — is JPQL and runs in PostgreSQL;
 * what is pinned here is that the owner and everybody else reach different queries, which is the decision that
 * predicate hangs on.
 */
class ProfileCommunitiesServiceTest {

    private static final UUID VIEWER = Uuid7.generate();
    private static final UUID OWNER = Uuid7.generate();
    private static final Instant NOW = Instant.parse("2026-10-01T09:00:00Z");

    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private final MembershipRepository memberships =
            Mockito.mock(MembershipRepository.class, Mockito.CALLS_REAL_METHODS);
    private final CommunityRepository communities = Mockito.mock(CommunityRepository.class);
    private final CommunityProjector projector = Mockito.mock(CommunityProjector.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final RateLimiter rateLimiter = Mockito.mock(RateLimiter.class);
    private final ProfileCommunitiesService service = new ProfileCommunitiesService(memberships, communities,
            projector, privacy, rateLimiter, new SignedCursor(PropertiesFixture.defaults(), clock),
            PropertiesFixture.defaults(), clock);

    private final NexoraPrincipal viewer = principal(VIEWER);
    private final NexoraPrincipal owner = principal(OWNER);

    @Nested
    @DisplayName("gates")
    class Gates {

        @Test
        @DisplayName("an invisible profile is USER_NOT_FOUND, and nothing is read or charged")
        void profileGateFirst() {
            when(privacy.canViewProfile(viewer, OWNER)).thenReturn(PrivacyDecision.denyNotFound(
                    ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.BLOCK, "blocked"));

            assertThatThrownBy(() -> service.communitiesOf(viewer, OWNER, null, null))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.USER_NOT_FOUND);
            verify(privacy, never()).canViewGraphList(any(), any(), any());
            verifyNoInteractions(communities, rateLimiter);
        }

        @Test
        @DisplayName("a withheld tab is COMMUNITIES_LIST_PRIVATE, not an empty page")
        void tabGateSecond() {
            when(privacy.canViewProfile(viewer, OWNER)).thenReturn(PrivacyDecision.allow());
            when(privacy.canViewGraphList(viewer, OWNER, PrivacySetting.PROFILE_COMMUNITIES_VISIBILITY))
                    .thenReturn(PrivacyDecision.denyForbidden(ErrorCode.COMMUNITIES_LIST_PRIVATE,
                            PrivacyDecision.Rule.AUDIENCE, "tab hidden"));

            assertThatThrownBy(() -> service.communitiesOf(viewer, OWNER, null, null))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.COMMUNITIES_LIST_PRIVATE);
            verify(memberships, never()).findProfileCommunitiesFirstPage(any(), any(), any(), any());
            verifyNoInteractions(rateLimiter);
        }
    }

    @Nested
    @DisplayName("queries")
    class Queries {

        @Test
        @DisplayName("the owner reads the unfiltered own-tab query; anybody else reads the viewer-filtered one")
        void ownerAndViewerSplit() {
            allowAll();

            service.communitiesOf(owner, OWNER, 10, null);
            service.communitiesOf(viewer, OWNER, 10, null);

            verify(memberships).findOwnProfileCommunitiesFirstPage(OWNER, Limit.of(11));
            verify(memberships).findProfileCommunitiesFirstPage(OWNER, VIEWER, NOW, Limit.of(11));
        }

        @Test
        @DisplayName("a page is capped at 50 and fetches one extra row to learn whether there is more")
        void cap() {
            allowAll();

            service.communitiesOf(viewer, OWNER, 10_000, null);

            verify(memberships).findProfileCommunitiesFirstPage(eq(OWNER), eq(VIEWER), eq(NOW),
                    eq(Limit.of(ProfileCommunitiesService.PAGE_MAX + 1)));
        }

        @Test
        @DisplayName("the next cursor resumes strictly after the last row, at full timestamp precision")
        void cursorRoundTrip() {
            allowAll();
            // Microseconds on purpose: Cursor.ofInstant would truncate this to milliseconds and skip ties.
            Instant t1 = Instant.parse("2026-09-30T10:00:00.123456Z");
            Instant t2 = Instant.parse("2026-09-30T09:00:00.654321Z");
            UUID c1 = Uuid7.generate();
            UUID c2 = Uuid7.generate();
            UUID c3 = Uuid7.generate();
            when(memberships.findProfileCommunitiesFirstPage(OWNER, VIEWER, NOW, Limit.of(3))).thenReturn(List.of(
                    MembershipEntity.member(c1, OWNER, t1),
                    MembershipEntity.member(c2, OWNER, t2),
                    MembershipEntity.member(c3, OWNER, t2.minusSeconds(60))));
            when(communities.findAllActiveByIdIn(anyList())).thenReturn(List.of(community(c2), community(c1)));

            Page<?> first = service.communitiesOf(viewer, OWNER, 2, null);

            assertThat(first.nextCursor()).isNotNull();
            service.communitiesOf(viewer, OWNER, 2, first.nextCursor());
            verify(memberships).findProfileCommunitiesAfter(OWNER, VIEWER, t2, c2, NOW, Limit.of(3));
        }

        @Test
        @DisplayName("communities reach the projector in membership order, not the batch read's order")
        @SuppressWarnings("unchecked")
        void membershipOrder() {
            allowAll();
            UUID c1 = Uuid7.generate();
            UUID c2 = Uuid7.generate();
            when(memberships.findProfileCommunitiesFirstPage(eq(OWNER), eq(VIEWER), eq(NOW), any())).thenReturn(List.of(
                    MembershipEntity.member(c1, OWNER, NOW.minusSeconds(10)),
                    MembershipEntity.member(c2, OWNER, NOW.minusSeconds(20))));
            when(communities.findAllActiveByIdIn(anyList())).thenReturn(List.of(community(c2), community(c1)));

            Page<?> page = service.communitiesOf(viewer, OWNER, 20, null);

            ArgumentCaptor<List<CommunityEntity>> captor = ArgumentCaptor.forClass(List.class);
            verify(projector).projectAll(eq(viewer), captor.capture());
            assertThat(captor.getValue()).extracting(CommunityEntity::getId).containsExactly(c1, c2);
            assertThat(page.nextCursor()).isNull();
        }

        @Test
        @DisplayName("a cursor issued for one profile is refused on another")
        void cursorBoundToProfile() {
            allowAll();
            UUID other = Uuid7.generate();
            when(memberships.findProfileCommunitiesFirstPage(eq(OWNER), eq(VIEWER), eq(NOW), any())).thenReturn(List.of(
                    MembershipEntity.member(Uuid7.generate(), OWNER, NOW.minusSeconds(10)),
                    MembershipEntity.member(Uuid7.generate(), OWNER, NOW.minusSeconds(20))));

            String cursor = service.communitiesOf(viewer, OWNER, 1, null).nextCursor();

            assertThat(cursor).isNotNull();
            assertThatThrownBy(() -> service.communitiesOf(viewer, other, 1, cursor))
                    .isInstanceOf(NexoraException.class)
                    .extracting(e -> ((NexoraException) e).code())
                    .isEqualTo(ErrorCode.INVALID_CURSOR);
        }
    }

    // ------------------------------------------------------------------ fixtures

    private void allowAll() {
        when(privacy.canViewProfile(any(), any())).thenReturn(PrivacyDecision.allow());
        when(privacy.canViewGraphList(any(), any(), any())).thenReturn(PrivacyDecision.allow());
    }

    private static CommunityEntity community(UUID id) {
        return CommunityEntity.create(id, "c-" + id.toString().substring(0, 8), "Community", null,
                CommunityVisibility.PUBLIC, null, OWNER, false, false, false, NOW);
    }

    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(userId, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
}
