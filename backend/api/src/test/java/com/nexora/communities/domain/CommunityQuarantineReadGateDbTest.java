package com.nexora.communities.domain;

import com.nexora.communities.api.CommunityStaffListing;
import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.infrastructure.*;
import com.nexora.feed.api.FeedNegativeSignals;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ReachLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.HashtagFollows;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.profiles.api.InterestProfile;
import com.nexora.recommendations.api.RecommendationDomain;
import com.nexora.recommendations.api.RecommendationView;
import com.nexora.recommendations.domain.*;
import com.nexora.recommendations.infrastructure.CandidateRepository;
import com.nexora.recommendations.infrastructure.ImpressionRepository;
import com.nexora.shortvideo.api.ShortVideoAccess;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.*;
import java.util.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual current metadata/content/search/distribution/own-invite gates at the expiry boundary before cleanup. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityQuarantineReadGateDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void activeAndExpiredQuarantinePreserveShellPrivateBoundariesAndCurrentDiscovery() {
        try (var f = new Fixture()) {
            UUID publicId = f.community(CommunityVisibility.PUBLIC);
            UUID privateId = f.community(CommunityVisibility.PRIVATE);
            UUID restricted = f.community(CommunityVisibility.RESTRICTED);
            UUID control = f.community(CommunityVisibility.PUBLIC);
            f.quarantine(publicId);
            UUID invite = f.invite(publicId);
            // Cache a stale candidate while the quarantine is active, shortly before its expiry.
            f.clock.now = NOW.plus(Duration.ofHours(24)).minusNanos(1000);
            f.cache(publicId);
            f.cache(control);
            var shell = f.tx.execute(s -> f.projector.project(f.outsider, f.authority.resolve(f.outsider, publicId)));
            assertThat(shell.quarantined()).isTrue();
            assertThat(shell.canRead()).isFalse();
            assertThat(f.read(publicId, f.owner)).isTrue();
            assertThat(f.read(publicId, f.viewer)).isFalse();
            assertThat(f.read(restricted, f.viewer)).isFalse();
            assertThatThrownBy(() -> f.tx.execute(s -> f.authority.resolve(f.outsider, privateId)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.COMMUNITY_NOT_FOUND));
            assertThat(f.discover()).contains(control, restricted).doesNotContain(publicId, privateId);
            assertThat(f.search()).contains(control, restricted).doesNotContain(publicId, privateId);
            assertThat(f.profile()).doesNotContain(publicId, privateId, restricted).contains(control);
            assertThat(f.inviteEligible(invite)).isEmpty();
            assertThat(f.staff("QUARANTINED")).containsExactly(publicId);
            assertThat(f.recommend()).extracting(RecommendationView::candidateId).containsExactly(control);
            assertThat(f.impressions(publicId)).isZero();

            // Read-time expiry must work without awaiting the worker or clearing the marker.
            f.clock.now = NOW.plus(Duration.ofHours(24));
            assertThat(f.jdbc.queryForObject("SELECT quarantine_decision_id IS NOT NULL FROM communities_community WHERE id=?",
                    Boolean.class, publicId)).isTrue();
            var expired = f.tx.execute(s -> f.projector.project(f.outsider, f.authority.resolve(f.outsider, publicId)));
            assertThat(expired.quarantined()).isFalse();
            assertThat(expired.canRead()).isTrue();
            assertThat(f.read(publicId, f.viewer)).isTrue();
            assertThat(f.discover()).contains(publicId, control, restricted).doesNotContain(privateId);
            assertThat(f.search()).contains(publicId, control, restricted).doesNotContain(privateId);
            assertThat(f.profile()).contains(publicId, control).doesNotContain(privateId, restricted);
            assertThat(f.inviteEligible(invite)).containsExactly(invite);
            assertThat(f.staff("QUARANTINED")).isEmpty();
            assertThat(f.staff("ACTIVE")).contains(publicId, control, restricted, privateId);
            assertThat(f.recommend()).extracting(RecommendationView::candidateId)
                    .containsExactlyInAnyOrder(publicId, control);
            assertThat(f.impressions(publicId)).isOne();
        }
    }

    @Test void currentNoticeOnlyForActiveNonBannedMembersAndNoLegacyOrExpiryDetail() {
        try (var f = new Fixture()) {
            UUID c = f.community(CommunityVisibility.PUBLIC), legacy = f.community(CommunityVisibility.PUBLIC);
            UUID member = UUID.randomUUID(), banned = UUID.randomUUID();
            f.tx.executeWithoutResult(s -> {
                f.memberships.save(MembershipEntity.member(c,member,NOW));
                f.memberships.save(MembershipEntity.member(c,banned,NOW));
                f.bans.save(BanEntity.of(c,banned,"Synthetic fixture",f.owner,NOW,null));
            });
            f.quarantine(c);
            for (UUID id : List.of(f.owner,member)) {
                var actor = principal(id);
                var own = f.tx.execute(s -> f.projector.project(actor,f.authority.resolve(actor,c)));
                assertThat(own.quarantined()).isTrue();
                assertThat(own.quarantineNotice()).isNotNull();
                assertThat(own.quarantineNotice().reasonCode())
                        .isEqualTo(com.nexora.communities.api.CommunityQuarantine.PublicReasonCode.SPAM);
                assertThat(own.quarantineNotice().expiresAt()).isEqualTo(NOW.plus(Duration.ofHours(24)));
                var batch = f.tx.execute(s -> f.projector.projectAll(actor,List.of(f.communities.findActiveById(c).orElseThrow())));
                assertThat(batch.getFirst().quarantineNotice()).isEqualTo(own.quarantineNotice());
            }
            for (UUID id : List.of(f.viewer,banned)) {
                var actor = principal(id);
                var view = f.tx.execute(s -> f.projector.project(actor,f.authority.resolve(actor,c)));
                assertThat(view.quarantined()).isTrue();
                assertThat(view.quarantineNotice()).isNull();
                var batch = f.tx.execute(s -> f.projector.projectAll(actor,List.of(f.communities.findActiveById(c).orElseThrow())));
                assertThat(batch.getFirst().quarantineNotice()).isNull();
            }
            f.jdbc.update("UPDATE communities_community SET quarantined_at=?,quarantine_case_id=? WHERE id=?",
                    java.sql.Timestamp.from(NOW),UUID.randomUUID(),legacy);
            var old = f.tx.execute(s -> f.projector.project(principal(f.owner),f.authority.resolve(principal(f.owner),legacy)));
            assertThat(old.quarantined()).isTrue();
            assertThat(old.quarantineNotice()).isNull();
            f.clock.now = NOW.plus(Duration.ofHours(24));
            assertThat(f.tx.execute(s -> f.projector.project(principal(member),f.authority.resolve(principal(member),c)))
                    .quarantineNotice()).isNull();
            assertThat(f.jdbc.queryForObject("SELECT quarantine_public_reason_code FROM communities_community WHERE id=?",
                    String.class,c)).isEqualTo("SPAM");
        }
    }

    @Test void currentRecommendationBatchWithholdsLegacyQuarantinePrivateJoinedAndBannedNotOnlyAtGeneration() {
        try (var f = new Fixture()) {
            UUID active = f.community(CommunityVisibility.PUBLIC);
            UUID legacy = f.community(CommunityVisibility.PUBLIC);
            UUID privateId = f.community(CommunityVisibility.PRIVATE);
            UUID restricted = f.community(CommunityVisibility.RESTRICTED);
            UUID joined = f.community(CommunityVisibility.PUBLIC);
            UUID banned = f.community(CommunityVisibility.PUBLIC);
            UUID control = f.community(CommunityVisibility.PUBLIC);
            f.quarantine(active);
            f.jdbc.update("""
                    UPDATE communities_community SET quarantined_at=?,quarantine_case_id=?
                     WHERE id=?
                    """, java.sql.Timestamp.from(NOW.minusSeconds(1)), UUID.randomUUID(), legacy);
            f.tx.executeWithoutResult(s -> {
                f.memberships.save(MembershipEntity.member(joined, f.viewer, NOW));
                f.bans.save(BanEntity.of(banned, f.viewer, "Synthetic", f.owner, NOW, null));
            });
            f.clock.now = NOW.plus(Duration.ofHours(23));
            for (UUID id : List.of(active, legacy, privateId, restricted, joined, banned, control)) {
                f.cache(id);
            }
            assertThat(f.recommend()).extracting(RecommendationView::candidateId).containsExactly(control);
            assertThat(f.impressions(active)).isZero();
            assertThat(f.impressions(legacy)).isZero();
            assertThat(f.impressions(privateId)).isZero();
            assertThat(f.impressions(restricted)).isZero();
            assertThat(f.impressions(joined)).isZero();
            assertThat(f.impressions(banned)).isZero();
            f.clock.now = NOW.plus(Duration.ofHours(24));
            assertThat(f.recommend()).extracting(RecommendationView::candidateId)
                    .containsExactlyInAnyOrder(active, control);
            assertThat(f.impressions(legacy)).isZero();
            assertThat(f.read(legacy, f.viewer)).isFalse();
        }
    }

    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class AdjustableClock extends Clock {
        Instant now = NOW;
        @Override public Instant instant() { return now; }
        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return Clock.fixed(now, zone); }
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner = UUID.randomUUID(), viewer = UUID.randomUUID();
        final NexoraPrincipal outsider = principal(viewer);
        final List<UUID> ids = new ArrayList<>();
        final String keyword = "fixture" + owner.toString().replace("-", "");
        final AdjustableClock clock = new AdjustableClock();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final CommunityRepository communities;
        final MembershipRepository memberships;
        final BanRepository bans;
        final InviteRepository invites;
        final CommunityAccessImpl access;
        final CommunityAuthority authority;
        final CommunityProjector projector;
        final CommunityQuarantineStore store;
        final CommunityStaffListingStore staff;
        final CandidateRepository candidates;
        final RecommendationService recommendations;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(BanEntity.class)
                    .addAnnotatedClass(InviteEntity.class).addAnnotatedClass(JoinRequestEntity.class)
                    .addAnnotatedClass(CandidateEntity.class).addAnnotatedClass(ImpressionEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            communities = factory.getRepository(CommunityRepository.class);
            memberships = factory.getRepository(MembershipRepository.class);
            bans = factory.getRepository(BanRepository.class);
            invites = factory.getRepository(InviteRepository.class);
            var joins = factory.getRepository(JoinRequestRepository.class);
            access = new CommunityAccessImpl(communities, memberships, bans, clock);
            authority = new CommunityAuthority(communities, memberships, bans, clock);
            projector = new CommunityProjector(memberships, joins, bans, mock(AccountDirectory.class), clock);
            store = new CommunityQuarantineStore(jdbc);
            staff = new CommunityStaffListingStore(jdbc, clock);
            candidates = factory.getRepository(CandidateRepository.class);
            var graph = mock(SocialGraph.class);
            var generator = new CommunityCandidateGenerator(graph, access);
            var reach = mock(ReachLimits.class);
            when(reach.limitedAmong(any(), anyCollection())).thenReturn(Set.of());
            recommendations = new RecommendationService(mock(AccountDirectory.class), candidates,
                    factory.getRepository(ImpressionRepository.class), mock(PeopleCandidateGenerator.class),
                    generator, mock(ShortVideoAccess.class), mock(PrivacyDecisionService.class), graph,
                    clock, reach, mock(InterestProfile.class), mock(HashtagFollows.class),
                    mock(PostCandidateGenerator.class), mock(FeedNegativeSignals.class));
        }

        UUID community(CommunityVisibility visibility) {
            UUID id = UUID.randomUUID();
            ids.add(id);
            tx.executeWithoutResult(s -> {
                communities.save(CommunityEntity.create(id, "fixture-" + id, keyword, null,
                        visibility, null, owner, false, false, true, NOW));
                memberships.save(MembershipEntity.owner(id, owner, NOW));
            });
            return id;
        }

        void quarantine(UUID id) {
            tx.executeWithoutResult(s -> store.apply(id, owner, UUID.randomUUID(), UUID.randomUUID(),
                    NOW, NOW.plus(Duration.ofHours(24)), com.nexora.communities.api.CommunityQuarantine.PublicReasonCode.SPAM));
        }

        UUID invite(UUID id) {
            UUID invite = UUID.randomUUID();
            tx.executeWithoutResult(s -> invites.save(InviteEntity.pending(invite, id, owner, viewer, NOW)));
            return invite;
        }

        boolean read(UUID id, UUID reader) {
            return Boolean.TRUE.equals(tx.execute(s -> access.canReadContent(id, reader)));
        }

        List<UUID> discover() {
            return tx.execute(s -> communities.findDiscoverable(null, null, null, clock.instant(), Limit.of(100)))
                    .stream().map(CommunityEntity::getId).toList();
        }

        List<UUID> search() {
            return tx.execute(s -> communities.search(keyword, clock.instant(), 100)).stream()
                    .map(CommunityEntity::getId).toList();
        }

        List<UUID> profile() {
            return tx.execute(s -> memberships.findProfileCommunities(owner, viewer, null, null, clock.instant(),
                            Limit.of(100))).stream().map(MembershipEntity::getCommunityId).toList();
        }

        List<UUID> inviteEligible(UUID invite) {
            return tx.execute(s -> invites.eligibleAmong(viewer, clock.instant(), List.of(invite)));
        }

        List<UUID> staff(String state) {
            return staff.staffPage(new CommunityStaffListing.Query(state, owner, null, null, null, null, 100))
                    .stream().map(CommunityStaffListing.Row::communityId).toList();
        }

        void cache(UUID id) {
            tx.executeWithoutResult(s -> candidates.save(CandidateEntity.of(UUID.randomUUID(), viewer,
                    RecommendationDomain.COMMUNITIES, CandidateEntity.CandidateType.COMMUNITY, id, 1,
                    RecommendationView.FALLBACK_POPULAR, clock.instant())));
        }

        List<RecommendationView> recommend() {
            return tx.execute(s -> recommendations.forDomain(outsider, RecommendationDomain.COMMUNITIES, 20));
        }

        int impressions(UUID candidate) {
            return jdbc.queryForObject("""
                    SELECT count(*) FROM recommendations_impression WHERE user_id=? AND candidate_id=?
                    """, Integer.class, viewer, candidate);
        }

        @Override public void close() {
            jdbc.update("DELETE FROM recommendations_impression WHERE user_id=?", viewer);
            jdbc.update("DELETE FROM recommendations_candidate WHERE user_id=?", viewer);
            for (UUID id : ids) jdbc.update("DELETE FROM communities_community WHERE id=? AND owner_id=?", id, owner);
            emf.close();
        }
    }
}
