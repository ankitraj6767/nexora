package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityMemberView;
import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.BanRepository;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.JoinRequestRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.data.domain.Limit;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

/**
 * PRIVACY_MODEL.md §4.1: a blocked pair are absent from each other's community member list, and the
 * member count is unchanged.
 */
@DisplayName("communities: roster hides a blocked member")
class MembershipRosterBlockTest {

    private static final Instant NOW = Instant.parse("2026-10-02T09:00:00Z");
    private static final UUID COMMUNITY = Uuid7.generate();
    private static final UUID VIEWER = Uuid7.generate();
    private static final UUID BLOCKED = Uuid7.generate();
    private static final UUID OTHER = Uuid7.generate();

    private final MembershipRepository memberships = Mockito.mock(MembershipRepository.class);
    private final CommunityAuthority authority = Mockito.mock(CommunityAuthority.class);
    private final CommunityProjector projector = Mockito.mock(CommunityProjector.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    private final MembershipService service = new MembershipService(
            Mockito.mock(CommunityRepository.class), memberships,
            Mockito.mock(JoinRequestRepository.class), Mockito.mock(com.nexora.communities.infrastructure.InviteRepository.class), Mockito.mock(BanRepository.class),
            authority, projector, Mockito.mock(CommunityModerationLog.class),
            Mockito.mock(com.nexora.platform.event.DomainEventPublisher.class),
            new SignedCursor(PropertiesFixture.defaults(), clock), PropertiesFixture.defaults(),
            privacy, clock);

    @BeforeEach
    void setUp() {
        CommunityEntity community = CommunityEntity.create(COMMUNITY, "open-room", "Open Room", null,
                CommunityVisibility.PUBLIC, null, VIEWER, false, false, true, NOW);
        community.adjustMemberCount(2);
        MembershipEntity viewerRow = MembershipEntity.member(COMMUNITY, VIEWER, NOW);
        when(authority.resolve(any(), eq(COMMUNITY)))
                .thenReturn(new CommunityAuthority.Resolved(community, viewerRow));
        when(memberships.findRoster(eq(COMMUNITY), any(), any(), any(Limit.class)))
                .thenReturn(List.of(
                        MembershipEntity.member(COMMUNITY, BLOCKED, NOW.minusSeconds(10)),
                        MembershipEntity.member(COMMUNITY, OTHER, NOW.minusSeconds(20)),
                        MembershipEntity.member(COMMUNITY, VIEWER, NOW.minusSeconds(30))));
        when(privacy.canViewProfileBatch(any(), any())).thenReturn(Map.of(
                BLOCKED, PrivacyDecision.denyNotFound(
                        com.nexora.platform.error.ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.BLOCK, "BLOCKED_EITHER_DIRECTION"),
                OTHER, PrivacyDecision.allow(),
                VIEWER, PrivacyDecision.allow()));
        when(projector.projectMembers(any(), eq(false))).thenAnswer(call -> {
            List<MembershipEntity> rows = call.getArgument(0);
            return rows.stream()
                    .map(row -> new CommunityMemberView(row.getUserId(), "h", "n",
                            CommunityRole.MEMBER, row.getJoinedAt()))
                    .toList();
        });
    }

    @Test
    void aBlockedMemberIsOmittedAndTheCountIsUnchanged() {
        Page<CommunityMemberView> page = service.roster(principal(VIEWER), COMMUNITY, 20, null);

        assertThat(page.items()).extracting(CommunityMemberView::userId)
                .containsExactly(OTHER, VIEWER)
                .doesNotContain(BLOCKED);
        assertThat(page.totalCount()).isEqualTo(3);
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
    }
}
