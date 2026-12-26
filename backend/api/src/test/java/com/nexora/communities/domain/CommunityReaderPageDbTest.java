package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityMemberView;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.api.JoinRequestView;
import com.nexora.communities.infrastructure.BanRepository;
import com.nexora.communities.infrastructure.CommunityRepository;
import com.nexora.communities.infrastructure.JoinRequestRepository;
import com.nexora.communities.infrastructure.InviteRepository;
import com.nexora.communities.infrastructure.MembershipRepository;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Real migrated disposable PostgreSQL membership/queue keysets with synthetic identity decisions. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityReaderPageDbTest {

    private static final Instant NOW = Instant.parse("2026-12-25T10:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final UUID A = UUID.fromString("11111111-1111-4111-8111-111111111111");
    private static final UUID B = UUID.fromString("22222222-2222-4222-8222-222222222222");
    private static final UUID C = UUID.fromString("33333333-3333-4333-8333-333333333333");
    private static EntityManagerFactory emf;
    private static EntityManager em;
    private static TransactionTemplate tx;
    private static CommunityRepository communities;
    private static MembershipRepository memberships;
    private static JoinRequestRepository requests;

    @BeforeAll
    static void repositories() {
        var source = ThrowawayPostgres.dataSource();
        var config = new Configuration().addAnnotatedClass(CommunityEntity.class)
                .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(JoinRequestEntity.class).addAnnotatedClass(BanEntity.class);
        config.getProperties().put("hibernate.connection.datasource", source);
        config.setProperty("hibernate.hbm2ddl.auto", "validate");
        emf = config.buildSessionFactory();
        var manager = new JpaTransactionManager(emf);
        manager.setJpaDialect(new HibernateJpaDialect());
        manager.setDataSource(source);
        manager.afterPropertiesSet();
        tx = new TransactionTemplate(manager);
        em = SharedEntityManagerCreator.createSharedEntityManager(emf);
        var factory = new JpaRepositoryFactory(em);
        communities = factory.getRepository(CommunityRepository.class);
        memberships = factory.getRepository(MembershipRepository.class);
        requests = factory.getRepository(JoinRequestRepository.class);
    }

    @AfterAll
    static void close() {
        if (emf != null) {
            emf.close();
        }
    }

    @Test
    void rosterUsesOnlyRenderedBoundariesAndKeepsKnownInactiveManagerContext() {
        tx.executeWithoutResult(status -> {
            UUID group = UUID.randomUUID();
            NexoraPrincipal owner = principal(UUID.randomUUID());
            NexoraPrincipal member = principal(UUID.randomUUID());
            CommunityEntity community = community(group, owner.userId());
            community.adjustMemberCount(59);
            em.persist(community);
            em.flush();
            em.persist(MembershipEntity.owner(group, owner.userId(), NOW));
            em.persist(MembershipEntity.member(group, member.userId(), NOW));

            Map<UUID, PrivacyDecision> decisions = new HashMap<>();
            Map<UUID, AccountDirectory.Account> accounts = new HashMap<>();
            allowed(decisions, accounts, owner.userId(), NexoraPrincipal.AccountState.ACTIVE);
            allowed(decisions, accounts, member.userId(), NexoraPrincipal.AccountState.ACTIVE);
            List<UUID> hidden = hiddenActors(decisions, accounts);
            for (int i = 0; i < hidden.size(); i++) {
                em.persist(MembershipEntity.member(group, hidden.get(i), NOW.plusSeconds(100 + i)));
            }
            privateProfile(decisions, accounts, A);
            allowed(decisions, accounts, B, NexoraPrincipal.AccountState.ACTIVE);
            suspended(decisions, accounts, C);
            Instant at = NOW.plusSeconds(50).plusNanos(123_456_000);
            em.persist(MembershipEntity.member(group, A, at));
            em.persist(MembershipEntity.member(group, B, at.plusNanos(1_000)));
            em.persist(MembershipEntity.member(group, C, at.plusNanos(2_000)));
            em.flush();
            em.clear();

            Services services = services(decisions, accounts);
            Page<CommunityMemberView> first = services.members().roster(member, group, 1, null);
            assertThat(first.items()).extracting(CommunityMemberView::userId).containsExactly(B);
            assertThat(first.totalCount()).isEqualTo(Long.valueOf(community.getMemberCount()));
            assertSafe(first.nextCursor(), B, at.plusNanos(1_000), hidden);
            assertThat(readable(first.nextCursor())).doesNotContain(C.toString(), at.plusNanos(2_000).toString());
            Page<CommunityMemberView> second = services.members().roster(member, group, 1, first.nextCursor());
            assertThat(second.items()).extracting(CommunityMemberView::userId).containsExactly(A);
            assertSafe(second.nextCursor(), A, at, hidden);
            // A manager can still see known suspended accounts to remove them, but not unresolved/blocked rows.
            Page<CommunityMemberView> manager = services.members().roster(owner, group, 3, null);
            assertThat(manager.items()).extracting(CommunityMemberView::userId).containsExactly(C, B, A);
            assertSafe(manager.nextCursor(), A, at, hidden);
            assertThat(manager.totalCount()).isEqualTo(first.totalCount());
            assertThatThrownBy(() -> services.members().roster(principal(UUID.randomUUID()), group, 1, null))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.COMMUNITY_NOT_FOUND));
            status.setRollbackOnly();
        });
    }

    @Test
    void moderatorQueueWithholdsUnresolvedIdentitiesAndPrivateApplicationsRetainWarrantedContext() {
        tx.executeWithoutResult(status -> {
            UUID group = UUID.randomUUID();
            NexoraPrincipal owner = principal(UUID.randomUUID());
            NexoraPrincipal member = principal(UUID.randomUUID());
            em.persist(community(group, owner.userId()));
            em.flush();
            em.persist(MembershipEntity.owner(group, owner.userId(), NOW));
            em.persist(MembershipEntity.member(group, member.userId(), NOW));

            Map<UUID, PrivacyDecision> decisions = new HashMap<>();
            Map<UUID, AccountDirectory.Account> accounts = new HashMap<>();
            allowed(decisions, accounts, owner.userId(), NexoraPrincipal.AccountState.ACTIVE);
            allowed(decisions, accounts, member.userId(), NexoraPrincipal.AccountState.ACTIVE);
            List<UUID> hidden = hiddenActors(decisions, accounts);
            List<UUID> hiddenRequests = new ArrayList<>();
            for (int i = 0; i < hidden.size(); i++) {
                UUID id = UUID.randomUUID();
                hiddenRequests.add(id);
                em.persist(JoinRequestEntity.pending(id, group, hidden.get(i), "synthetic withheld application",
                        NOW.plusSeconds(i + 1)));
            }
            privateProfile(decisions, accounts, A);
            allowed(decisions, accounts, B, NexoraPrincipal.AccountState.ACTIVE);
            suspended(decisions, accounts, C);
            UUID requestA = UUID.randomUUID(), requestB = UUID.randomUUID(), requestC = UUID.randomUUID();
            Instant at = NOW.plusSeconds(100).plusNanos(123_456_000);
            em.persist(JoinRequestEntity.pending(requestA, group, A, "private profile chose to apply", at));
            em.persist(JoinRequestEntity.pending(requestB, group, B, "ordinary application", at.plusNanos(1_000)));
            em.persist(JoinRequestEntity.pending(requestC, group, C, "suspended applicant", at.plusNanos(2_000)));
            em.flush();
            em.clear();

            Services services = services(decisions, accounts);
            Page<JoinRequestView> first = services.queue().queue(owner, group, 1, null);
            assertThat(first.items()).extracting(JoinRequestView::id).containsExactly(requestA);
            assertThat(first.items().getFirst().message()).isEqualTo("private profile chose to apply");
            assertSafe(first.nextCursor(), requestA, at, hiddenRequests);
            Page<JoinRequestView> second = services.queue().queue(owner, group, 2, first.nextCursor());
            assertThat(second.items()).extracting(JoinRequestView::id).containsExactly(requestB, requestC);
            assertThat(second.nextCursor()).isNull();
            assertThat(first.totalCount()).isEqualTo((long) hidden.size() + 3);
            assertThatThrownBy(() -> services.queue().queue(member, group, 1, null))
                    .isInstanceOf(NexoraException.class);
            // Own pending request remains readable even when no ordinary-reader decision can resolve the applicant.
            assertThat(services.queue().mine(principal(hidden.getFirst()), 5))
                    .extracting(JoinRequestView::id).containsExactly(hiddenRequests.getFirst());
            status.setRollbackOnly();
        });
    }

    private record Services(MembershipService members, JoinRequestService queue) {
    }

    private static Services services(Map<UUID, PrivacyDecision> decisions,
                                     Map<UUID, AccountDirectory.Account> accounts) {
        PrivacyDecisionService privacy = mock(PrivacyDecisionService.class);
        when(privacy.canViewProfileBatch(any(), any())).thenAnswer(call -> {
            Collection<UUID> ids = call.getArgument(1);
            Map<UUID, PrivacyDecision> found = new HashMap<>();
            for (UUID id : ids) {
                if (decisions.containsKey(id)) {
                    found.put(id, decisions.get(id));
                }
            }
            return found;
        });
        AccountDirectory identity = mock(AccountDirectory.class);
        when(identity.findAllById(any())).thenAnswer(call -> {
            Collection<UUID> ids = call.getArgument(0);
            return ids.stream().filter(accounts::containsKey).map(accounts::get).toList();
        });
        BanRepository bans = mock(BanRepository.class);
        CommunityAuthority authority = new CommunityAuthority(communities, memberships, bans, CLOCK);
        CommunityProjector projector = new CommunityProjector(memberships, requests, bans, identity, CLOCK);
        CommunityModerationLog log = mock(CommunityModerationLog.class);
        SignedCursor cursors = new SignedCursor(PropertiesFixture.defaults(), CLOCK);
        MembershipService members = new MembershipService(communities, memberships, requests, mock(InviteRepository.class), bans,
                authority, projector, log, mock(DomainEventPublisher.class), cursors, PropertiesFixture.defaults(),
                privacy, CLOCK);
        JoinRequestService queue = new JoinRequestService(requests, authority, projector, members, log, cursors,
                PropertiesFixture.defaults(), privacy, CLOCK);
        return new Services(members, queue);
    }

    private static List<UUID> hiddenActors(Map<UUID, PrivacyDecision> decisions,
                                          Map<UUID, AccountDirectory.Account> accounts) {
        List<UUID> hidden = new ArrayList<>();
        for (int i = 0; i < 55; i++) {
            UUID id = UUID.randomUUID();
            hidden.add(id);
            switch (i % 5) {
                case 0 -> {
                    accounts.put(id, account(id, NexoraPrincipal.AccountState.ACTIVE));
                    decisions.put(id, PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                            PrivacyDecision.Rule.BLOCK, "BLOCKED_EITHER_DIRECTION"));
                }
                case 1 -> decisions.put(id, PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                        PrivacyDecision.Rule.ACCOUNT_STATE, "TARGET_UNRESOLVED"));
                case 2 -> {
                    accounts.put(id, account(id, NexoraPrincipal.AccountState.ACTIVE));
                    decisions.put(id, PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                            PrivacyDecision.Rule.NONE, "EVALUATOR_ERROR"));
                }
                case 3 -> accounts.put(id, account(id, NexoraPrincipal.AccountState.ACTIVE)); // absent decision
                case 4 -> decisions.put(id, PrivacyDecision.allow()); // account disappeared before projection
                default -> throw new AssertionError();
            }
        }
        return hidden;
    }

    private static void allowed(Map<UUID, PrivacyDecision> decisions, Map<UUID, AccountDirectory.Account> accounts,
                                UUID id, NexoraPrincipal.AccountState state) {
        decisions.put(id, PrivacyDecision.allow());
        accounts.put(id, account(id, state));
    }

    private static void privateProfile(Map<UUID, PrivacyDecision> decisions,
                                       Map<UUID, AccountDirectory.Account> accounts, UUID id) {
        decisions.put(id, PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                PrivacyDecision.Rule.SETTING, "PROFILE_VISIBILITY_FRIENDS"));
        accounts.put(id, account(id, NexoraPrincipal.AccountState.ACTIVE));
    }

    private static void suspended(Map<UUID, PrivacyDecision> decisions,
                                  Map<UUID, AccountDirectory.Account> accounts, UUID id) {
        decisions.put(id, PrivacyDecision.denyNotFound(ErrorCode.USER_NOT_FOUND,
                PrivacyDecision.Rule.ACCOUNT_STATE, "STATE_SUSPENDED"));
        accounts.put(id, account(id, NexoraPrincipal.AccountState.SUSPENDED));
    }

    private static AccountDirectory.Account account(UUID id, NexoraPrincipal.AccountState state) {
        return new AccountDirectory.Account(id, "synthetic", "Synthetic", state,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "UTC", "IN", "IN", false, false);
    }

    private static CommunityEntity community(UUID id, UUID owner) {
        return CommunityEntity.create(id, "synthetic-privacy-" + id.toString().substring(0, 8),
                "Synthetic privacy group", null, CommunityVisibility.PRIVATE, null, owner,
                false, false, true, NOW);
    }

    private static void assertSafe(String cursor, UUID visible, Instant at, List<UUID> withheld) {
        assertThat(cursor).isNotBlank();
        String raw = readable(cursor);
        assertThat(raw).contains(visible.toString(), at.toString());
        for (UUID hidden : withheld) {
            assertThat(raw).doesNotContain(hidden.toString());
        }
    }

    private static String readable(String cursor) {
        return new String(Base64.getUrlDecoder().decode(cursor), StandardCharsets.UTF_8);
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null,
                "en", "IN");
    }
}
