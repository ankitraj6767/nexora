package com.nexora.communities.domain;

import com.nexora.communities.infrastructure.JoinRequestRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("communities: join-request decisions across a block")
class JoinRequestBlockTest {

    private static final Instant NOW = Instant.parse("2026-10-02T09:00:00Z");
    private static final UUID COMMUNITY = Uuid7.generate();
    private static final UUID MODERATOR = Uuid7.generate();
    private static final UUID APPLICANT = Uuid7.generate();
    private static final UUID REQUEST = Uuid7.generate();

    @Test
    void aBlockedModeratorCannotApproveOrDeny() {
        JoinRequestRepository requests = Mockito.mock(JoinRequestRepository.class);
        CommunityAuthority authority = Mockito.mock(CommunityAuthority.class);
        PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
        Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        JoinRequestService service = new JoinRequestService(requests, authority,
                Mockito.mock(CommunityProjector.class), Mockito.mock(MembershipService.class),
                Mockito.mock(CommunityModerationLog.class),
                new SignedCursor(PropertiesFixture.defaults(), clock), PropertiesFixture.defaults(),
                privacy, clock);

        when(authority.requireModerator(any(), any()))
                .thenReturn(new CommunityAuthority.Resolved(null,
                        MembershipEntity.member(COMMUNITY, MODERATOR, NOW)));
        when(requests.lockPendingInCommunity(REQUEST, COMMUNITY)).thenReturn(Optional.of(
                JoinRequestEntity.pending(REQUEST, COMMUNITY, APPLICANT, "please", NOW)));
        when(privacy.canCompleteMutualAction(any(), any()))
                .thenReturn(PrivacyDecision.denyNotFound(
                        ErrorCode.NOT_FOUND, PrivacyDecision.Rule.BLOCK, "BLOCKED_EITHER_DIRECTION"));

        NexoraPrincipal actor = new NexoraPrincipal(MODERATOR, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");

        assertThatThrownBy(() -> service.approve(actor, COMMUNITY, REQUEST))
                .isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> service.deny(actor, COMMUNITY, REQUEST, null))
                .isInstanceOf(NexoraException.class);
        verify(requests, never()).save(any());
    }
    @Test
    void failedAndUnresolvedReachabilityCannotApproveOrDeny() {
        JoinRequestRepository requests = Mockito.mock(JoinRequestRepository.class);
        CommunityAuthority authority = Mockito.mock(CommunityAuthority.class);
        PrivacyDecisionService privacy = Mockito.mock(PrivacyDecisionService.class);
        Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        JoinRequestService service = new JoinRequestService(requests, authority,
                Mockito.mock(CommunityProjector.class), Mockito.mock(MembershipService.class),
                Mockito.mock(CommunityModerationLog.class),
                new SignedCursor(PropertiesFixture.defaults(), clock), PropertiesFixture.defaults(), privacy, clock);
        when(authority.requireModerator(any(), any())).thenReturn(new CommunityAuthority.Resolved(null,
                MembershipEntity.member(COMMUNITY, MODERATOR, NOW)));
        JoinRequestEntity request = JoinRequestEntity.pending(REQUEST, COMMUNITY, APPLICANT, "synthetic", NOW);
        when(requests.lockPendingInCommunity(REQUEST, COMMUNITY)).thenReturn(Optional.of(request));
        NexoraPrincipal actor = new NexoraPrincipal(MODERATOR, Uuid7.generate(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");
        for (PrivacyDecision denied : java.util.List.of(
                PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.ACCOUNT_STATE,
                        "TARGET_UNRESOLVED"),
                PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.NONE,
                        "EVALUATOR_ERROR"))) {
            when(privacy.canCompleteMutualAction(any(), any())).thenReturn(denied);
            assertThatThrownBy(() -> service.approve(actor, COMMUNITY, REQUEST))
                    .isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> service.deny(actor, COMMUNITY, REQUEST, null))
                    .isInstanceOf(NexoraException.class);
        }
        verify(requests, never()).save(any());
        org.assertj.core.api.Assertions.assertThat(request.isPending()).isTrue();

        // A known suspended applicant may still be denied by an authorized moderator.
        when(privacy.canCompleteMutualAction(any(), any())).thenReturn(PrivacyDecision.denyNotFound(
                ErrorCode.USER_NOT_FOUND, PrivacyDecision.Rule.ACCOUNT_STATE, "STATE_SUSPENDED"));
        service.deny(actor, COMMUNITY, REQUEST, null);
        verify(requests).save(request);
        org.assertj.core.api.Assertions.assertThat(request.isPending()).isFalse();
    }

}
