package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationGroup;
import com.nexora.notifications.api.NotificationPreferenceCheck;
import com.nexora.notifications.infrastructure.NotificationGroupStore;
import java.util.concurrent.*;
import com.nexora.notifications.infrastructure.NotificationGroupLedgerSupport;
import com.nexora.notifications.infrastructure.NotificationRepository;
import com.nexora.notifications.infrastructure.PairBudgetStore;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.realtime.RealtimeBus;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.InteractionLimits;
import com.nexora.socialgraph.api.MutedKeywords;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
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
import static org.mockito.Mockito.*;

/** Synthetic distinct group actors and current visibility, real notification/group rows only. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class NotificationGroupDistinctDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void distinctActorsRemainExactAfterRecentSampleEviction(){
        try(var f=new Fixture()){
            UUID a=UUID.randomUUID(),b=UUID.randomUUID(),c=UUID.randomUUID(),d=UUID.randomUUID(),e=UUID.randomUUID();
            UUID group=f.notifyActor(a).orElseThrow().getGroupId();
            for(UUID actor:List.of(b,c,d,e))assertThat(f.notifyActor(actor)).isEmpty();
            assertThat(f.groups.find(group).orElseThrow().actorCount()).isEqualTo(5);
            assertThat(f.notifyActor(b)).isEmpty();
            assertThat(f.groups.find(group).orElseThrow().actorCount()).isEqualTo(5);
            assertThat(f.rowCount()).isOne();
        }
    }

    @Test void olderContributorNowWithheldCannotContributeToCurrentVisibleGroupTotal(){
        try(var f=new Fixture()){
            UUID a=UUID.randomUUID(),b=UUID.randomUUID(),c=UUID.randomUUID(),d=UUID.randomUUID(),e=UUID.randomUUID();
            UUID group=f.notifyActor(a).orElseThrow().getGroupId();
            for(UUID actor:List.of(b,c,d,e))assertThat(f.notifyActor(actor)).isEmpty();
            assertThat(f.group(group)).hasValueSatisfying(value->assertThat(value.actorCount()).isEqualTo(5));
            f.block(b);
            Optional<NotificationGroup> current=f.group(group);
            // Withhold detail if exact visible aggregate is unavailable, or report only a proven visible total.
            assertThat(current).hasValueSatisfying(value-> { assertThat(value.actorCount()).isEqualTo(4); assertThat(value.recentActorIds()).doesNotContain(b); });
            assertThat(f.rowCount()).isOne();
        }
    }

    @Test void ordinarySmallGroupKeepsDistinctSameActorAndOneTrayRow(){
        try(var f=new Fixture()){
            UUID a=UUID.randomUUID(),b=UUID.randomUUID(),c=UUID.randomUUID();
            UUID group=f.notifyActor(a).orElseThrow().getGroupId();
            assertThat(f.notifyActor(b)).isEmpty();assertThat(f.notifyActor(c)).isEmpty();
            assertThat(f.notifyActor(b)).isEmpty();
            assertThat(f.group(group)).hasValueSatisfying(value->{
                assertThat(value.actorCount()).isEqualTo(3);
                assertThat(value.recentActorIds()).containsExactlyInAnyOrder(a,b,c);
            });
            assertThat(f.rowCount()).isOne();
        }
    }

    @Test void sampledBlockedActorWithholdsDetailAndDoesNotRemoveOtherFrontRow(){
        try(var f=new Fixture()){
            UUID a=UUID.randomUUID(),b=UUID.randomUUID(),c=UUID.randomUUID();
            UUID group=f.notifyActor(a).orElseThrow().getGroupId();
            f.notifyActor(b);f.notifyActor(c);
            f.block(c);
            var current=f.group(group);
            if(current.isPresent()){
                assertThat(current.get().actorCount()).isEqualTo(2);
                assertThat(current.get().recentActorIds()).doesNotContain(c);
            }
            assertThat(f.rowCount()).isOne();
        }
    }

    @Test void simultaneousDistinctAndRepeatContributionsRemainOneExactGroup() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(4)){
            UUID front=UUID.randomUUID(),a=UUID.randomUUID(),b=UUID.randomUUID();
            UUID group=f.notifyActor(front).orElseThrow().getGroupId();
            var start=new CountDownLatch(1);
            List<Future<Optional<NotificationEntity>>> writes=new ArrayList<>();
            for(UUID actor:List.of(a,b,a,b))writes.add(pool.submit(()->{start.await();return f.notifyActor(actor);}));
            start.countDown();
            for(var write:writes)assertThat(write.get(15,TimeUnit.SECONDS)).isEmpty();
            assertThat(f.group(group)).hasValueSatisfying(value->assertThat(value.actorCount()).isEqualTo(3));
            assertThat(f.rowCount()).isOne();
        }
    }

    @Test void incompleteSnapshotUsesBoundedAuthoritativeLookupAndUnavailableLookupWithholds() {
        try(var f=new Fixture()){
            UUID a=UUID.randomUUID(),b=UUID.randomUUID();
            UUID group=f.notifyActor(a).orElseThrow().getGroupId();
            f.notifyActor(b);f.block(b);
            when(f.graph.blockSnapshot(f.owner)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(),false));
            assertThat(f.group(group)).hasValueSatisfying(value->assertThat(value.actorCount()).isOne());
            when(f.graph.blockedAmong(eq(f.owner),anyCollection())).thenThrow(new IllegalStateException("unavailable"));
            assertThat(f.group(group)).isEmpty();
        }
    }

    @Test void flagOffWriterStartsSeparateLegacyGroupAndLegacyDetailNeverClaimsExact() {
        try(var f=new Fixture()){
            UUID a=UUID.randomUUID(),b=UUID.randomUUID();
            UUID complete=f.notifyActor(a).orElseThrow().getGroupId();
            var legacy=new NotificationGroupStore(f.jdbc,new NotificationGroupLedgerSupport(false,f.jdbc));
            UUID second=f.tx.execute(s->legacy.record(f.owner,NotificationCategory.REACTION,"POST",f.target,b,NOW.plusSeconds(3))).groupId();
            assertThat(second).isNotEqualTo(complete);
            assertThat(f.group(complete)).hasValueSatisfying(value->assertThat(value.actorCount()).isOne());
            assertThat(f.group(second)).isEmpty();
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM notifications_group_actor WHERE group_id=?",Integer.class,second)).isZero();
        }
    }

    @Test void oldMixedWriterContaminationWithholdsDetailAndNewWriterStartsFresh() {
        try(var f=new Fixture()){
            UUID a=UUID.randomUUID(),b=UUID.randomUUID(),c=UUID.randomUUID();
            UUID group=f.notifyActor(a).orElseThrow().getGroupId();
            var oldWriter=new NotificationGroupStore(f.jdbc);
            f.tx.execute(s->oldWriter.record(f.owner,NotificationCategory.REACTION,"POST",f.target,b,NOW.plusSeconds(3)));
            assertThat(f.group(group)).isEmpty();
            UUID fresh=f.notifyActor(c).orElseThrow().getGroupId();
            assertThat(fresh).isNotEqualTo(group);
            assertThat(f.group(fresh)).hasValueSatisfying(value->assertThat(value.actorCount()).isOne());
        }
    }

    @Test void blockPurgeAndErasurePermanentlyRetractNonfrontContributor() {
        try(var f=new Fixture()){
            UUID a=UUID.randomUUID(),b=UUID.randomUUID(),c=UUID.randomUUID();
            UUID group=f.notifyActor(a).orElseThrow().getGroupId();
            f.notifyActor(b);f.notifyActor(c);
            var payload=new com.fasterxml.jackson.databind.ObjectMapper().createObjectNode()
                    .put("blockerId",b.toString()).put("blockedId",f.owner.toString());
            var handler=new NotificationPurgeHandler(f.rows,f.groups,Clock.fixed(NOW,ZoneOffset.UTC));
            f.tx.executeWithoutResult(s->handler.handle(mock(com.nexora.platform.event.OutboxEvent.class),payload));
            assertThat(f.group(group)).hasValueSatisfying(value->{assertThat(value.actorCount()).isEqualTo(2);assertThat(value.recentActorIds()).doesNotContain(b);});
            var erasure=new com.nexora.notifications.infrastructure.NotificationAccountErasure(
                    new com.nexora.platform.persistence.TableEraser(f.jdbc),f.groups);
            f.tx.execute(s->erasure.erase(c));
            assertThat(f.group(group)).hasValueSatisfying(value->{assertThat(value.actorCount()).isOne();assertThat(value.recentActorIds()).containsExactly(a);});
            assertThat(f.rowCount()).isOne();
        }
    }

    @Test void expiredGroupPruneCascadesLedgerPreservesBaseAndNextWriteCreatesNewGroup() {
        try(var f=new Fixture()){
            UUID first=f.notifyActor(UUID.randomUUID()).orElseThrow().getGroupId();
            assertThat(f.tx.<Integer>execute(s->f.groups.pruneExpired(NOW.plusSeconds(90L*86400+2),500))).isPositive();
            assertThat(f.group(first)).isEmpty();
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM notifications_group_actor WHERE group_id=?",Integer.class,first)).isZero();
            assertThat(f.rowCount()).isOne();
            assertThat(f.notifyActor(UUID.randomUUID()).orElseThrow().getGroupId()).isNotEqualTo(first);
        }
    }

    @Test void exportOnlyProvenVisibleGroupAggregatesNoContributorIdentifiers() {
        try(var f=new Fixture()){
            UUID a=UUID.randomUUID(),b=UUID.randomUUID(),c=UUID.randomUUID();
            UUID group=f.notifyActor(a).orElseThrow().getGroupId();
            f.notifyActor(b);f.notifyActor(c);
            List<Map<String,Object>> rows=new ArrayList<>();
            f.tx.executeWithoutResult(s->f.groups.exportVisibleComplete(f.owner,Set.of(b),rows::add));
            assertThat(rows).hasSize(1);
            assertThat(rows.getFirst()).containsEntry("id",group).containsEntry("actor_count",2L);
            assertThat(rows.getFirst()).doesNotContainKeys("actor_id","recent_actor_ids","actor_ledger_complete");
            rows.clear();
            f.tx.executeWithoutResult(s->f.groups.exportVisibleComplete(f.owner,Set.of(a),rows::add));
            assertThat(rows).isEmpty();
        }
    }

    @Test void recipientErasureRemovesOwnLedgerAndBothDirectionPurgeRetractsExactPairs() {
        try(var f=new Fixture()){
            UUID a=UUID.randomUUID(),b=UUID.randomUUID();
            UUID group=f.notifyActor(a).orElseThrow().getGroupId();f.notifyActor(b);
            UUID inverse=f.tx.execute(s->f.groups.record(b,NotificationCategory.REACTION,"POST",f.target,f.owner,NOW)).groupId();
            f.tx.execute(s->f.groups.retractBetween(f.owner,b));
            assertThat(f.group(group)).hasValueSatisfying(value->assertThat(value.recentActorIds()).containsExactly(a));
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM notifications_group_actor WHERE group_id=?",Integer.class,inverse)).isZero();
            var erasure=new com.nexora.notifications.infrastructure.NotificationAccountErasure(
                    new com.nexora.platform.persistence.TableEraser(f.jdbc),f.groups);
            f.tx.execute(s->erasure.erase(f.owner));
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM notifications_group_actor WHERE group_id=?",Integer.class,group)).isZero();
            assertThat(f.jdbc.queryForObject("SELECT count(*) FROM notifications_group WHERE id=?",Integer.class,group)).isZero();
            assertThat(f.rowCount()).isZero();
            f.jdbc.update("DELETE FROM notifications_group WHERE recipient_id=?",b);
        }
    }

    @Test void orphanedFrontDoesNotExposeGroupAndNextActorOpensFreshGroup() {
        try(var f=new Fixture()){
            UUID first=f.notifyActor(UUID.randomUUID()).orElseThrow().getGroupId();
            f.jdbc.update("DELETE FROM notifications_notification WHERE recipient_id=?",f.owner);
            assertThat(f.group(first)).isEmpty();
            UUID second=f.notifyActor(UUID.randomUUID()).orElseThrow().getGroupId();
            assertThat(second).isNotEqualTo(first);
            assertThat(f.group(second)).hasValueSatisfying(value->assertThat(value.actorCount()).isOne());
            assertThat(f.rowCount()).isOne();
        }
    }

    @Test void schemaReadyDefaultOffAndCurrentFrontBlockWithholdsWholeDetail() {
        try(var f=new Fixture()){
            var off=new NotificationGroupLedgerSupport(false,f.jdbc);
            assertThat(off.schemaReady()).isTrue();assertThat(off.writesEnabled()).isFalse();
            UUID front=UUID.randomUUID(),other=UUID.randomUUID();
            UUID group=f.notifyActor(front).orElseThrow().getGroupId();f.notifyActor(other);
            f.block(front);
            assertThat(f.group(group)).isEmpty();
            assertThat(f.rowCount()).isOne();
        }
    }

    @Test void latestWithheldContributorCannotRevealTheirTimestampOrIdentifier() {
        try(var f=new Fixture()){
            UUID front=UUID.randomUUID(),visible=UUID.randomUUID(),hidden=UUID.randomUUID();
            UUID group=f.notifyActor(front).orElseThrow().getGroupId();
            Instant latestVisible=NOW.plusSeconds(20);
            f.tx.execute(s->f.groups.record(f.owner,NotificationCategory.REACTION,"POST",f.target,visible,latestVisible));
            f.tx.execute(s->f.groups.record(f.owner,NotificationCategory.REACTION,"POST",f.target,hidden,NOW.plusSeconds(40)));
            f.block(hidden);
            assertThat(f.group(group)).hasValueSatisfying(value->{
                assertThat(value.actorCount()).isEqualTo(2);
                assertThat(value.lastAt()).isEqualTo(latestVisible);
                assertThat(value.recentActorIds()).containsExactly(visible,front);
            });
        }
    }

    @Test void unavailableStartupProofCannotMutateExistingCompleteGroup() {
        try(var f=new Fixture()){
            UUID front=UUID.randomUUID(),next=UUID.randomUUID();
            UUID group=f.notifyActor(front).orElseThrow().getGroupId();
            var unavailable=mock(NotificationGroupLedgerSupport.class);
            var compatible=new NotificationGroupStore(f.jdbc,unavailable);
            var result=f.tx.execute(s->compatible.record(f.owner,NotificationCategory.REACTION,"POST",f.target,next,NOW));
            assertThat(result.created()).isTrue();assertThat(result.groupId()).isNull();
            assertThat(f.group(group)).hasValueSatisfying(value->{
                assertThat(value.actorCount()).isOne();
                assertThat(value.recentActorIds()).containsExactly(front);
            });
            assertThat(f.rowCount()).isOne();
        }
    }

    private static NexoraPrincipal principal(UUID owner){
        return new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable{
        final UUID owner=UUID.randomUUID(),other=UUID.randomUUID(),blocked=UUID.randomUUID(),allowed=UUID.randomUUID();
        final long prefix=UUID.randomUUID().getMostSignificantBits();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final NotificationRepository rows;
        final NotificationGroupStore groups;
        final UUID target=UUID.randomUUID();
        final Set<UUID> blockedActors=new HashSet<>();
        final NotificationService service;
        final SignedCursor cursors;
        final SocialGraph graph=mock(SocialGraph.class);
        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(NotificationEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();
            tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            rows=factory.getRepository(NotificationRepository.class);
            var props=PropertiesFixture.defaults();var clock=Clock.fixed(NOW.plusSeconds(1),ZoneOffset.UTC);
            cursors=new SignedCursor(props,clock);
            when(graph.blockedAmong(any(UUID.class),anyCollection())).thenAnswer(call->{
                Collection<UUID> candidates=call.getArgument(1);
                return candidates.stream().filter(blockedActors::contains).collect(java.util.stream.Collectors.toSet());
            });
            when(graph.blockSnapshot(owner)).thenAnswer(call->new SocialGraph.BlockSnapshot(blockedActors,true));
            var prefs=mock(NotificationPreferenceCheck.class);when(prefs.allowsInApp(any(UUID.class),any(NotificationCategory.class))).thenReturn(true);
            var budgets=mock(PairBudgetStore.class);when(budgets.tryConsume(any(),any(),any())).thenReturn(true);
            groups=new NotificationGroupStore(jdbc,new NotificationGroupLedgerSupport(true,jdbc));
            service=new NotificationService(rows,groups,budgets,prefs,graph,mock(RealtimeBus.class),props,clock,
                    mock(NotificationDeliveryService.class),mock(MutedKeywords.class),mock(InteractionLimits.class),List.of());
        }
        void block(UUID actor){blockedActors.add(actor);}
        Optional<NotificationEntity> notifyActor(UUID actor){
            return tx.execute(s->service.notify(NotificationService.Notify.of(owner,NotificationCategory.REACTION,actor,"POST",target)));
        }
        Optional<NotificationGroup> group(UUID id){return tx.execute(s->service.group(principal(owner),id));}
        int rowCount(){return jdbc.queryForObject("SELECT count(*) FROM notifications_notification WHERE recipient_id=?",Integer.class,owner);}
        @Override public void close(){
            jdbc.update("DELETE FROM notifications_notification WHERE recipient_id IN (?,?)",owner,other);
            jdbc.update("DELETE FROM notifications_group WHERE recipient_id=?",owner);emf.close();
        }
    }
}
