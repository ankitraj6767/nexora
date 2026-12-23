package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.BanRepository;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.platform.id.Uuid7;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;

/**
 * Realtime subscription is membership, not HTTP readability: a public community's non-member
 * can read it and still must not attach to {@code community:{id}}.
 */
@DisplayName("community access: realtime subscription")
class CommunityAccessImplTest {

    private static final Instant NOW = Instant.parse("2026-09-01T10:00:00Z");

    private final CommunityRepository communities = Mockito.mock(CommunityRepository.class);
    private final MembershipRepository memberships = Mockito.mock(MembershipRepository.class);
    private final BanRepository bans = Mockito.mock(BanRepository.class);
    private CommunityAccessImpl access;

    private final UUID communityId = Uuid7.generate();
    private final UUID memberId = Uuid7.generate();
    private final UUID strangerId = Uuid7.generate();
    private CommunityEntity community;

    @BeforeEach
    void create() {
        access = new CommunityAccessImpl(communities, memberships, bans,
                Clock.fixed(NOW, ZoneOffset.UTC));
        community = CommunityEntity.create(communityId, "open-room", "Open Room", null,
                CommunityVisibility.PUBLIC, null, memberId, false, false, true, NOW);
        when(communities.findActiveById(communityId)).thenReturn(Optional.of(community));
        when(bans.isBanned(any(), any(), eq(NOW))).thenReturn(false);
    }

    @Test
    void anActiveMemberMaySubscribe() {
        when(memberships.findActive(communityId, memberId))
                .thenReturn(Optional.of(MembershipEntity.owner(communityId, memberId, NOW)));
        assertThat(access.canSubscribeRealtime(communityId, memberId)).isTrue();
    }

    @Test
    void aNonMemberOfAPublicCommunityMayNotSubscribe() {
        when(memberships.findActive(communityId, strangerId)).thenReturn(Optional.empty());
        assertThat(access.canReadContent(communityId, strangerId)).isTrue();
        assertThat(access.canSubscribeRealtime(communityId, strangerId)).isFalse();
    }

    @Test
    void aBannedAccountMayNotSubscribe() {
        when(memberships.findActive(communityId, memberId))
                .thenReturn(Optional.of(MembershipEntity.owner(communityId, memberId, NOW)));
        when(bans.isBanned(communityId, memberId, NOW)).thenReturn(true);
        assertThat(access.canSubscribeRealtime(communityId, memberId)).isFalse();
    }

    @Test
    void aMissingCommunityIsRefused() {
        when(communities.findActiveById(communityId)).thenReturn(Optional.empty());
        assertThat(access.canSubscribeRealtime(communityId, memberId)).isFalse();
    }

    @Test
    void aQuarantinedCommunityStillAdmitsItsMembers() {
        community.quarantine(NOW, Uuid7.generate());
        when(memberships.findActive(communityId, memberId))
                .thenReturn(Optional.of(MembershipEntity.owner(communityId, memberId, NOW)));
        when(memberships.findActive(communityId, strangerId)).thenReturn(Optional.empty());
        assertThat(access.canSubscribeRealtime(communityId, memberId)).isTrue();
        assertThat(access.canSubscribeRealtime(communityId, strangerId)).isFalse();
    }

    @Test
    void nullIdsAreRefused() {
        assertThat(access.canSubscribeRealtime(null, memberId)).isFalse();
        assertThat(access.canSubscribeRealtime(communityId, null)).isFalse();
    }
}
