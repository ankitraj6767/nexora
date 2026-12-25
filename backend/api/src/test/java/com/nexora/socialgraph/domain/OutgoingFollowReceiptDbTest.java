package com.nexora.socialgraph.domain;

import com.nexora.socialgraph.api.SocialGraph.OutgoingFollowState;
import com.nexora.socialgraph.infrastructure.*;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;
import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class OutgoingFollowReceiptDbTest {
    @Test void actualOutgoingStateTracksPendingApprovalAndCancellationWithoutIncomingDisclosure() {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(FollowEntity.class).addAnnotatedClass(BlockEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID owner = UUID.randomUUID(), target = UUID.randomUUID(), id = UUID.randomUUID(), reverseId = UUID.randomUUID();
        Instant now = Instant.now();
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect()); manager.setDataSource(ds); manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var follows = factory.getRepository(FollowRepository.class);
            var blocks = factory.getRepository(BlockRepository.class);
            var graph = new SocialGraphService(blocks, follows, mock(FriendshipRepository.class),
                    mock(CloseFriendRepository.class), mock(RestrictRepository.class), mock(MuteRepository.class),
                    mock(FriendRequestRepository.class), Clock.systemUTC(), mock(GraphCounterStore.class));

            tx.executeWithoutResult(s -> em.persist(new FollowEntity(id, owner, target, FollowEntity.State.PENDING, now)));
            assertThat(tx.<OutgoingFollowState>execute(s -> graph.outgoingFollowState(owner, target))).isEqualTo(OutgoingFollowState.PENDING);
            assertThat(tx.<OutgoingFollowState>execute(s -> graph.outgoingFollowState(target, owner))).isEqualTo(OutgoingFollowState.NONE);
            assertThat(tx.<Long>execute(s -> follows.countFollowing(owner))).isZero();
            tx.executeWithoutResult(s -> follows.activatePending(id, target));
            assertThat(tx.<OutgoingFollowState>execute(s -> graph.outgoingFollowState(owner, target))).isEqualTo(OutgoingFollowState.ACTIVE);
            tx.executeWithoutResult(s -> em.persist(new FollowEntity(reverseId, target, owner, FollowEntity.State.PENDING, now)));
            assertThat(tx.<OutgoingFollowState>execute(s -> graph.outgoingFollowState(owner, target))).isEqualTo(OutgoingFollowState.ACTIVE);
            assertThat(tx.<OutgoingFollowState>execute(s -> graph.outgoingFollowState(target, owner))).isEqualTo(OutgoingFollowState.PENDING);

            tx.executeWithoutResult(s -> follows.deleteById(reverseId));
            assertThat(tx.<OutgoingFollowState>execute(s -> graph.outgoingFollowState(target, owner))).isEqualTo(OutgoingFollowState.NONE);

            // Synthetic stale edge before graph fanout/purge: the primary block gate wins in both directions.
            tx.executeWithoutResult(s -> em.persist(new BlockEntity(UUID.randomUUID(), target, owner, now)));
            assertThat(tx.<OutgoingFollowState>execute(s -> graph.outgoingFollowState(owner, target))).isEqualTo(OutgoingFollowState.BLOCKED);
            assertThat(tx.<OutgoingFollowState>execute(s -> graph.outgoingFollowState(target, owner))).isEqualTo(OutgoingFollowState.BLOCKED);
        } finally {
            var jdbc = ThrowawayPostgres.jdbc();
            jdbc.update("DELETE FROM socialgraph_follow WHERE id IN (?, ?)", id, reverseId);
            jdbc.update("DELETE FROM socialgraph_block WHERE blocker_id=? AND blocked_id=?", target, owner);
        }
    }
}
