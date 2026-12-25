package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityRole;
import com.nexora.communities.infrastructure.BanRepository;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.JoinRequestRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * A community moderator in a block with an account cannot remove or ban it, and the refusal is the same
 * {@code 404 NOT_FOUND} a non-member gets, so it reveals neither the membership nor the block
 * ({@code PRIVACY_MODEL.md} §4.1, communities row).
 */
@DisplayName("communities: remove and ban across a block")
class MembershipBlockedModeratorTest {

    private static final Instant NOW = Instant.parse("2026-10-02T09:00:00Z");
    private static final UUID COMMUNITY = Uuid7.generate();
    private static final UUID MODERATOR = Uuid7.generate();
    private static final UUID MEMBER = Uuid7.generate();

    private final MembershipRepository memberships = Mockito.mock(MembershipRepository.class);
    private final CommunityRepository communities = Mockito.mock(CommunityRepository.class);
    private final BanRepository bans = Mockito.mock(BanRepository.class);
    private final JoinRequestRepository joinRequests = Mockito.mock(JoinRequestRepository.class);
    private final CommunityAuthority authority = Mockito.mock(CommunityAuthority.class);
    private final CommunityModerationLog moderationLog = Mockito.mock(CommunityModerationLog.class);
    private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
    private final PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    private final MembershipService service = new MembershipService(communities, memberships, joinRequests, Mockito.mock(com.nexora.communities.infrastructure.InviteRepository.class), bans,
            authority, Mockito.mock(CommunityProjector.class), moderationLog, events,
            new SignedCursor(PropertiesFixture.defaults(), clock), PropertiesFixture.defaults(), privacy, clock);

    private MembershipEntity member;

    @BeforeEach
    void setUp() {
        MembershipEntity moderatorRow = MembershipEntity.member(COMMUNITY, MODERATOR, NOW.minusSeconds(86_400));
        moderatorRow.assignRole(CommunityRole.MODERATOR);
        when(authority.requireModerator(any(), any()))
                .thenReturn(new CommunityAuthority.Resolved(null, moderatorRow));
        member = MembershipEntity.member(COMMUNITY, MEMBER, NOW.minusSeconds(3_600));
        when(memberships.findActive(COMMUNITY, MEMBER)).thenReturn(Optional.of(member));
        when(bans.findAny(any(), any())).thenReturn(Optional.empty());
        when(joinRequests.findPending(any(), any())).thenReturn(Optional.empty());
        when(privacy.canCompleteMutualAction(any(), any())).thenReturn(PrivacyDecision.allow());
    }

    private void blocked() {
        when(privacy.canCompleteMutualAction(any(), Mockito.eq(MEMBER))).thenReturn(PrivacyDecision.denyNotFound(
                ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.BLOCK, "BLOCKED_EITHER_DIRECTION"));
    }

    @Test
    @DisplayName("removing a member in a block is NOT_FOUND, exactly like removing a non-member, and changes nothing")
    void removeRefused() {
        blocked();

        assertThatThrownBy(() -> service.removeMember(moderator(), COMMUNITY, MEMBER, "spam"))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));

        UUID stranger = Uuid7.generate();
        assertThatThrownBy(() -> service.removeMember(moderator(), COMMUNITY, stranger, "spam"))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));

        assertThat(member.isActive()).isTrue();
        verify(memberships, never()).save(any());
        verify(communities, never()).adjustMemberCount(any(), anyInt());
        verifyNoInteractions(moderationLog, events);
    }

    @Test
    @DisplayName("banning an account in a block is NOT_FOUND whether or not it is a member, and writes no ban")
    void banRefused() {
        blocked();

        assertThatThrownBy(() -> service.ban(moderator(), COMMUNITY, MEMBER, "spam", null))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));

        UUID blockedOutsider = Uuid7.generate();
        when(privacy.canCompleteMutualAction(any(), Mockito.eq(blockedOutsider))).thenReturn(
                PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.BLOCK, "BLOCKED"));
        assertThatThrownBy(() -> service.ban(moderator(), COMMUNITY, blockedOutsider, null, null))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));

        assertThat(member.isActive()).isTrue();
        verify(bans, never()).save(any());
        verify(memberships, never()).save(any());
        verifyNoInteractions(moderationLog, events);
    }

    @Test
    @DisplayName("a known suspended account can still be removed by a moderator")
    void accountStateDoesNotRefuse() {
        when(privacy.canCompleteMutualAction(any(), Mockito.eq(MEMBER))).thenReturn(PrivacyDecision.denyNotFound(
                ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.ACCOUNT_STATE, "STATE_SUSPENDED"));

        service.removeMember(moderator(), COMMUNITY, MEMBER, "spam");

        assertThat(member.isActive()).isFalse();
        verify(memberships).save(member);
        verify(communities).adjustMemberCount(COMMUNITY, -1);
    }

    @Test
    @DisplayName("with no block, a moderator bans a member as before")
    void unblockedBanProceeds() {
        service.ban(moderator(), COMMUNITY, MEMBER, "spam", null);

        assertThat(member.isActive()).isFalse();
        verify(bans).save(any(BanEntity.class));
        verify(moderationLog).record(Mockito.eq(COMMUNITY), Mockito.eq(MODERATOR),
                Mockito.eq(ModerationLogEntity.Action.MEMBER_BANNED), Mockito.eq(ModerationLogEntity.TargetType.MEMBER),
                Mockito.eq(MEMBER), Mockito.eq("spam"));
    }

    private static NexoraPrincipal moderator() {
        return new NexoraPrincipal(MODERATOR, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", null);
    }
    @Test
    void unresolvedAndFailedDecisionsCannotRemoveOrBan() {
        for (PrivacyDecision denied : java.util.List.of(
                PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.ACCOUNT_STATE,
                        "TARGET_UNRESOLVED"),
                PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.NONE,
                        "EVALUATOR_ERROR"))) {
            when(privacy.canCompleteMutualAction(any(), Mockito.eq(MEMBER))).thenReturn(denied);
            assertThatThrownBy(() -> service.removeMember(moderator(), COMMUNITY, MEMBER, "spam"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));
            assertThatThrownBy(() -> service.ban(moderator(), COMMUNITY, MEMBER, "spam", null))
                    .isInstanceOf(NexoraException.class);
        }
        assertThat(member.isActive()).isTrue();
        verify(memberships, never()).save(any());
        verify(bans, never()).save(any());
    }

}
