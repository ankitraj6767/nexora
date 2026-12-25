package com.nexora.socialgraph.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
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
import java.util.Optional;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class OutgoingFriendRequestReceiptDbTest {
    @Test
    void receiptIncludesOnlyTheViewersOwnLivePendingId() {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(FriendRequestEntity.class).addAnnotatedClass(BlockEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID owner = UUID.randomUUID(), target = UUID.randomUUID(), unrelated = UUID.randomUUID();
        UUID outgoing = UUID.randomUUID(), incoming = UUID.randomUUID(), renewed = UUID.randomUUID(),
                accepted = UUID.randomUUID(), blockId = UUID.randomUUID();
        Instant now = Instant.parse("2026-12-01T10:00:00Z");
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var requests = factory.getRepository(FriendRequestRepository.class);
            var blocks = factory.getRepository(BlockRepository.class);
            var graph = new SocialGraphService(blocks, mock(FollowRepository.class), mock(FriendshipRepository.class),
                    mock(CloseFriendRepository.class), mock(RestrictRepository.class), mock(MuteRepository.class),
                    requests, Clock.systemUTC(), mock(GraphCounterStore.class));

            tx.executeWithoutResult(s -> em.persist(new FriendRequestEntity(incoming,target,owner,null,now)));
            assertThat(tx.<Optional<UUID>>execute(s -> graph.outgoingPendingFriendRequest(owner,target))).isEmpty();
            assertThat(tx.<Optional<UUID>>execute(s -> graph.outgoingPendingFriendRequest(target,owner))).contains(incoming);
            assertThat(tx.<Optional<UUID>>execute(s -> graph.outgoingPendingFriendRequest(unrelated,target))).isEmpty();

            tx.executeWithoutResult(s -> requests.findById(incoming).orElseThrow().decide(FriendRequestEntity.State.DECLINED,now.plusSeconds(1)));
            assertThat(tx.<Optional<UUID>>execute(s -> graph.outgoingPendingFriendRequest(target,owner))).isEmpty();
            tx.executeWithoutResult(s -> em.persist(new FriendRequestEntity(outgoing,owner,target,null,now.plusSeconds(2))));
            assertThat(tx.<Optional<UUID>>execute(s -> graph.outgoingPendingFriendRequest(owner,target))).contains(outgoing);
            assertThat(tx.<Optional<UUID>>execute(s -> graph.outgoingPendingFriendRequest(target,owner))).isEmpty();
            tx.executeWithoutResult(s -> requests.findById(outgoing).orElseThrow().decide(FriendRequestEntity.State.CANCELLED,now.plusSeconds(3)));
            assertThat(tx.<Optional<UUID>>execute(s -> graph.outgoingPendingFriendRequest(owner,target))).isEmpty();

            tx.executeWithoutResult(s -> em.persist(new FriendRequestEntity(accepted,owner,target,null,now.plusSeconds(4))));
            tx.executeWithoutResult(s -> requests.findById(accepted).orElseThrow().decide(FriendRequestEntity.State.ACCEPTED,now.plusSeconds(5)));
            assertThat(tx.<Optional<UUID>>execute(s -> graph.outgoingPendingFriendRequest(owner,target))).isEmpty();
            tx.executeWithoutResult(s -> em.persist(new FriendRequestEntity(renewed,owner,target,null,now.plusSeconds(6))));
            assertThat(tx.<Optional<UUID>>execute(s -> graph.outgoingPendingFriendRequest(owner,target))).contains(renewed);
            assertThat(tx.<Optional<UUID>>execute(s -> graph.outgoingPendingFriendRequest(owner,owner))).isEmpty();

            tx.executeWithoutResult(s -> em.persist(new BlockEntity(blockId,target,owner,now.plusSeconds(7))));
            assertThatThrownBy(() -> tx.execute(s -> graph.outgoingPendingFriendRequest(owner,target)))
                    .isInstanceOfSatisfying(NexoraException.class, failure -> assertThat(failure.code()).isEqualTo(ErrorCode.USER_NOT_FOUND));
            assertThatThrownBy(() -> tx.execute(s -> graph.outgoingPendingFriendRequest(target,owner)))
                    .isInstanceOfSatisfying(NexoraException.class, failure -> assertThat(failure.code()).isEqualTo(ErrorCode.USER_NOT_FOUND));
        } finally {
            var jdbc = ThrowawayPostgres.jdbc();
            jdbc.update("DELETE FROM socialgraph_friend_request WHERE id IN (?,?,?,?)",incoming,outgoing,accepted,renewed);
            jdbc.update("DELETE FROM socialgraph_block WHERE id=?",blockId);
        }
    }
}
