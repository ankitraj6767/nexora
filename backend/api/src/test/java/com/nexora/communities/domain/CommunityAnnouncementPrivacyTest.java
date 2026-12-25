package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityAnnouncementView;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.AnnouncementRepository;
import com.nexora.communities.infrastructure.BanRepository;
import com.nexora.communities.infrastructure.JoinRequestRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.communities.infrastructure.ModerationLogRepository;
import com.nexora.communities.infrastructure.RuleRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.Limit;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/** The announcement list is an ordinary reader surface, not an extra identity-disclosure route. */
class CommunityAnnouncementPrivacyTest {

    private static final Instant NOW = Instant.parse("2026-12-26T00:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private final UUID group = UUID.randomUUID();
    private final NexoraPrincipal owner = principal(UUID.randomUUID());
    private final AnnouncementRepository announcements = mock(AnnouncementRepository.class);
    private final CommunityAuthority authority = mock(CommunityAuthority.class);
    private final AccountDirectory accounts = mock(AccountDirectory.class);
    private final PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
    private final CommunityModerationLog log = mock(CommunityModerationLog.class);
    private final CommunityProjector projector = new CommunityProjector(mock(MembershipRepository.class),
            mock(JoinRequestRepository.class), mock(BanRepository.class), accounts, CLOCK);
    private final CommunityContentService service = new CommunityContentService(mock(RuleRepository.class),
            announcements, mock(ModerationLogRepository.class), authority, projector, log, privacy, CLOCK);

    @Test
    void ordinaryReadersAndModeratorsCannotReceiveWithheldAuthorsOrTheirAnnouncements() {
        CommunityEntity community = community(CommunityVisibility.PUBLIC);
        when(authority.resolve(eq(owner), eq(group))).thenReturn(new CommunityAuthority.Resolved(community,
                MembershipEntity.owner(group, owner.userId(), NOW)));
        when(authority.resolve(eq(null), eq(group))).thenReturn(new CommunityAuthority.Resolved(community, null));

        Map<UUID, PrivacyDecision> decisions = new HashMap<>();
        Map<UUID, AccountDirectory.Account> directory = new HashMap<>();
        List<AnnouncementEntity> rows = new ArrayList<>();
        List<UUID> withheld = new ArrayList<>();
        for (int i = 0; i < 6; i++) {
            UUID author = UUID.randomUUID();
            withheld.add(author);
            rows.add(announcement(author, "synthetic hidden " + i, NOW.minusSeconds(i)));
            if (i != 3 && i != 4) {
                directory.put(author, account(author, i == 5
                        ? NexoraPrincipal.AccountState.SUSPENDED : NexoraPrincipal.AccountState.ACTIVE));
            }
            switch (i) {
                case 0 -> decisions.put(author, denied(PrivacyDecision.Rule.BLOCK, "BLOCKED_EITHER_DIRECTION"));
                case 1 -> { } // absent result: deny
                case 2 -> decisions.put(author, denied(PrivacyDecision.Rule.NONE, "EVALUATOR_ERROR"));
                case 3 -> decisions.put(author, denied(PrivacyDecision.Rule.ACCOUNT_STATE, "TARGET_UNRESOLVED"));
                case 4 -> decisions.put(author, PrivacyDecision.allow()); // account disappeared at hydration
                case 5 -> decisions.put(author, denied(PrivacyDecision.Rule.ACCOUNT_STATE, "STATE_SUSPENDED"));
                default -> throw new AssertionError();
            }
        }
        UUID privateAuthor = UUID.randomUUID();
        UUID ordinaryAuthor = UUID.randomUUID();
        decisions.put(privateAuthor, denied(PrivacyDecision.Rule.SETTING, "PROFILE_VISIBILITY_FRIENDS"));
        decisions.put(ordinaryAuthor, PrivacyDecision.allow());
        directory.put(privateAuthor, account(privateAuthor, NexoraPrincipal.AccountState.ACTIVE));
        directory.put(ordinaryAuthor, account(ordinaryAuthor, NexoraPrincipal.AccountState.ACTIVE));
        rows.add(announcement(privateAuthor, "contextual community notice", NOW.minusSeconds(10)));
        rows.add(announcement(ordinaryAuthor, "ordinary notice", NOW.minusSeconds(11)));

        when(announcements.findForCommunity(group, null, null, Limit.of(AnnouncementEntity.MAX_PER_COMMUNITY)))
                .thenReturn(rows);
        when(privacy.canViewProfileBatch(any(), any())).thenReturn(decisions);
        when(accounts.findAllById(any())).thenAnswer(call -> {
            java.util.Collection<UUID> ids = call.getArgument(0);
            return ids.stream().filter(directory::containsKey).map(directory::get).toList();
        });

        // Even the owner reads announcements through the ordinary gate; known inactive cleanup is separate.
        List<CommunityAnnouncementView> result = service.announcements(owner, group, 2);
        assertThat(result).extracting(CommunityAnnouncementView::createdBy).containsExactly(privateAuthor, ordinaryAuthor);
        assertThat(result).extracting(CommunityAnnouncementView::body)
                .containsExactly("contextual community notice", "ordinary notice");
        assertThat(result).extracting(CommunityAnnouncementView::createdBy).doesNotContainAnyElementsOf(withheld);
        // Signed-out public reads must not bypass current account/profile-resolution decisions, either.
        assertThat(service.announcements(null, group, 2)).extracting(CommunityAnnouncementView::createdBy)
                .containsExactly(privateAuthor, ordinaryAuthor);
        verify(privacy).canViewProfileBatch(eq(null), any());
    }

    @Test
    void restrictedNonmemberFailsBeforeAnnouncementOrIdentityQueries() {
        when(authority.resolve(eq(owner), eq(group))).thenReturn(new CommunityAuthority.Resolved(
                community(CommunityVisibility.RESTRICTED), null));
        assertThatThrownBy(() -> service.announcements(owner, group, 2))
                .isInstanceOfSatisfying(NexoraException.class,
                        ex -> assertThat(ex.code()).isEqualTo(ErrorCode.FORBIDDEN));
        verifyNoInteractions(announcements, accounts, privacy);
    }

    @Test
    void warrantedOwnWriteResponseDoesNotDependOnForeignReaderResolution() {
        when(authority.requireModerator(owner, group)).thenReturn(new CommunityAuthority.Resolved(
                community(CommunityVisibility.PUBLIC), MembershipEntity.owner(group, owner.userId(), NOW)));
        // The original owner write response stays valid even if directory hydration temporarily has no account.
        CommunityAnnouncementView written = service.announce(owner, group, "own synthetic notice", null);
        assertThat(written.body()).isEqualTo("own synthetic notice");
        assertThat(written.createdBy()).isEqualTo(owner.userId());
        verify(announcements).save(any(AnnouncementEntity.class));
        verifyNoInteractions(privacy);
    }

    private CommunityEntity community(CommunityVisibility visibility) {
        return CommunityEntity.create(group, "synthetic-announcements", "Synthetic announcements", null,
                visibility, null, owner.userId(), false, false, true, NOW);
    }

    private AnnouncementEntity announcement(UUID author, String body, Instant at) {
        return AnnouncementEntity.of(UUID.randomUUID(), group, body, author, null, at);
    }

    private static PrivacyDecision denied(PrivacyDecision.Rule rule, String reason) {
        return PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND, rule, reason);
    }

    private static AccountDirectory.Account account(UUID id, NexoraPrincipal.AccountState state) {
        return new AccountDirectory.Account(id, "synthetic", "Synthetic", state,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "IN", "IN", false, false);
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
