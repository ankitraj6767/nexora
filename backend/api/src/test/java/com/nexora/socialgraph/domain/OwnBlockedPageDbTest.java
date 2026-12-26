package com.nexora.socialgraph.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.api.GraphEvents;
import com.nexora.socialgraph.infrastructure.*;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

/** Actual disposable graph edge paging; no real accounts or relationship mutations. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class OwnBlockedPageDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void tiedRowsBeyondOldCapCanAllBeReadAndUndoneWithoutIncomingOrForeignEdges() {
        try(var f=new Fixture()) {
            var expected=new ArrayList<RelationshipWriteService.Blocked>();
            for(int i=0;i<128;i++) expected.add(f.own(NOW));
            for(int i=0;i<7;i++) expected.add(f.own(NOW.minusSeconds(1)));
            for(int i=0;i<3;i++) expected.add(f.own(NOW.plusSeconds(1)));
            expected.sort(Comparator.comparing(RelationshipWriteService.Blocked::since).reversed()
                    .thenComparing(RelationshipWriteService.Blocked::userId,OwnBlockedPageDbTest::postgresUuid)
                    .thenComparing(b->b.userId().toString()));
            // The PostgreSQL UUID comparator above is descending, independent of Java's signed UUID ordering.
            UUID incoming=UUID.randomUUID();
            f.seed(incoming,f.owner,NOW.plusSeconds(5));
            UUID foreignTarget=UUID.randomUUID();
            f.seed(f.other,foreignTarget,NOW.plusSeconds(5));
            f.seed(f.other,f.owner,NOW.plusSeconds(6));

            var first=f.page(f.actor,null,null,999);
            assertThat(first).hasSize(100).containsExactlyElementsOf(expected.subList(0,100));
            var boundary=first.getLast();
            var next=f.page(f.actor,boundary.since(),boundary.userId(),100);
            assertThat(next).containsExactlyElementsOf(expected.subList(100,expected.size()));
            assertThat(next).hasSize(38);
            var end=next.getLast();
            assertThat(f.page(f.actor,end.since(),end.userId(),100)).isEmpty();
            assertThat(f.page(f.actor,boundary.since(),null,100))
                    .allSatisfy(row->assertThat(row.since()).isBefore(boundary.since())).hasSize(7);
            assertThat(first).noneMatch(b->b.userId().equals(incoming)||b.userId().equals(foreignTarget));
            assertThat(next).noneMatch(b->b.userId().equals(incoming)||b.userId().equals(foreignTarget));
            assertThat(f.page(f.otherActor,null,null,100)).extracting(RelationshipWriteService.Blocked::userId)
                    .containsExactly(f.owner,foreignTarget);

            var undo=next.getFirst();
            f.tx.executeWithoutResult(s->f.writes.unblock(f.actor,undo.userId()));
            f.tx.executeWithoutResult(s->f.writes.unblock(f.actor,undo.userId()));
            assertThat(f.page(f.actor,boundary.since(),boundary.userId(),100)).doesNotContain(undo).hasSize(37);
            assertThat(f.count(f.owner)).isEqualTo(137);
            assertThat(f.count(f.other)).isEqualTo(2);assertThat(f.count(incoming)).isOne();
            verify(f.events).publish(any(GraphEvents.UserUnblocked.class));
            verifyNoMoreInteractions(f.events);
        }
    }

    @Test void firstAndContinuationUseExactOwnerCompositeIndexAndInvalidPairIsRejected() {
        try(var f=new Fixture()) {
            f.seedMany(3000,NOW);
            f.jdbc.execute("ANALYZE socialgraph_block");
            var first=f.page(f.actor,null,null,20);
            assertThat(first).hasSize(20);
            var boundary=first.getLast();
            assertThat(f.page(f.actor,boundary.since(),boundary.userId(),20)).hasSize(20);
            assertThatThrownBy(()->f.page(f.actor,null,boundary.userId(),20)).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            // Representative synthetic cardinality and fresh statistics. Verify natural ordered scans with
            // no extra sort, not a wall-clock performance or production-plan claim.
            f.tx.executeWithoutResult(s->{
                String firstPlan=String.join("\n",f.jdbc.queryForList("""
                        EXPLAIN (COSTS OFF) SELECT * FROM socialgraph_block
                         WHERE blocker_id=? ORDER BY created_at DESC,blocked_id DESC LIMIT 20
                        """,String.class,f.owner));
                String nextPlan=String.join("\n",f.jdbc.queryForList("""
                        EXPLAIN (COSTS OFF) SELECT * FROM socialgraph_block
                         WHERE blocker_id=? AND (created_at,blocked_id)<(?,?)
                         ORDER BY created_at DESC,blocked_id DESC LIMIT 20
                        """,String.class,f.owner,java.sql.Timestamp.from(boundary.since()),boundary.userId()));
                assertThat(firstPlan).contains("socialgraph_block_blocker_keyset_idx").doesNotContain("Sort");
                assertThat(nextPlan).contains("socialgraph_block_blocker_keyset_idx").doesNotContain("Sort");
            });
        }
    }

    private static int postgresUuid(UUID a,UUID b) {
        int high=Long.compareUnsigned(b.getMostSignificantBits(),a.getMostSignificantBits());
        return high!=0?high:Long.compareUnsigned(b.getLeastSignificantBits(),a.getLeastSignificantBits());
    }
    private static NexoraPrincipal principal(UUID id) {
        return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID(),other=UUID.randomUUID();
        final NexoraPrincipal actor=principal(owner),otherActor=principal(other);
        final List<UUID> rowIds=new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final RelationshipWriteService writes;
        final DomainEventPublisher events=mock(DomainEventPublisher.class);
        @SuppressWarnings("unchecked")
        Fixture() {
            var dataSource=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(dataSource);
            var cfg=new Configuration().addAnnotatedClass(BlockEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",dataSource);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(dataSource);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var blocks=factory.getRepository(BlockRepository.class);
            writes=new RelationshipWriteService(mock(FollowRepository.class),mock(FriendshipRepository.class),
                    blocks,mock(CloseFriendRepository.class),mock(MuteRepository.class),mock(RestrictRepository.class),
                    mock(AccountDirectory.class),mock(PrivacyDecisionService.class),mock(RateLimiter.class),events,
                    PropertiesFixture.defaults(),Clock.fixed(NOW,ZoneOffset.UTC),mock(ObjectProvider.class),
                    mock(FollowerDailyStore.class),mock(GraphCounterStore.class));
        }
        RelationshipWriteService.Blocked own(Instant instant){
            UUID target=UUID.randomUUID();seed(owner,target,instant);
            return new RelationshipWriteService.Blocked(target,instant);
        }
        void seed(UUID blocker,UUID blocked,Instant at){
            UUID id=UUID.randomUUID();rowIds.add(id);
            jdbc.update("INSERT INTO socialgraph_block(id,blocker_id,blocked_id,created_at) VALUES (?,?,?,?)",
                    id,blocker,blocked,java.sql.Timestamp.from(at));
        }
        List<RelationshipWriteService.Blocked> page(NexoraPrincipal viewer,Instant before,UUID id,int limit){
            return tx.execute(s->writes.blockedByCaller(viewer,before,id,limit));
        }
        void seedMany(int count,Instant at){
            rowIds.addAll(jdbc.query("""
                    INSERT INTO socialgraph_block(id,blocker_id,blocked_id,created_at)
                    SELECT gen_random_uuid(),?,gen_random_uuid(),? FROM generate_series(1,?)
                    RETURNING id
                    """,(row,index)->row.getObject("id",UUID.class),
                    owner,java.sql.Timestamp.from(at),count));
        }
        int count(UUID blocker){return jdbc.queryForObject("SELECT count(*) FROM socialgraph_block WHERE blocker_id=?",
                Integer.class,blocker);}
        @Override public void close(){
            // Random fixture owner and exact row ids; bulk owner cleanup avoids thousands of round trips.
            jdbc.update("DELETE FROM socialgraph_block WHERE blocker_id=?",owner);
            jdbc.update("DELETE FROM socialgraph_block WHERE blocker_id=?",other);
            jdbc.execute((org.springframework.jdbc.core.ConnectionCallback<Void>) connection->{
                try(var delete=connection.prepareStatement("DELETE FROM socialgraph_block WHERE id=ANY(?)")){
                    var ids=connection.createArrayOf("uuid",rowIds.toArray(UUID[]::new));
                    try{delete.setArray(1,ids);delete.executeUpdate();}finally{ids.free();}
                }
                return null;
            });
            emf.close();
        }
    }
}
