package com.nexora.socialgraph.domain;

import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.socialgraph.web.FriendRequestController.RequestView;
import com.nexora.socialgraph.web.OutgoingFriendRequestPageController;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.socialgraph.infrastructure.*;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManager;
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
import java.time.ZoneId;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

/** Ordinary pending owner queue continuity, using actual PostgreSQL microseconds and UUID ordering. */
@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class OutgoingFriendRequestPageDbTest {
    private static final Instant NOW=Instant.parse("2027-01-02T11:00:00Z");

    @Test void ordinaryQueueWithTiedTimestampsReturnsEveryRequestExactlyOnce(){
        try(var f=new Fixture()){
            var tied=List.of(f.seed(NOW),f.seed(NOW),f.seed(NOW)).stream()
                    .sorted(Comparator.comparing(UUID::toString).reversed()).toList();
            var first=f.page(null,2);
            assertThat(ids(first)).containsExactlyElementsOf(tied.subList(0,2));
            assertThat(first.nextCursor()).isNotBlank();assertThat(first.totalCount()).isNull();
            var second=f.page(first.nextCursor(),2);
            assertThat(ids(second)).containsExactly(tied.getLast());
            assertThat(second.nextCursor()).isNull();assertThat(second.totalCount()).isNull();
            assertThat(ids(f.page(first.nextCursor(),2))).isEqualTo(ids(second));
        }
    }

    @Test void ordinaryDistinctTimestampQueueContinuesInExistingDescendingOrder(){
        try(var f=new Fixture()){
            UUID newest=f.seed(NOW),middle=f.seed(NOW.minusSeconds(1)),oldest=f.seed(NOW.minusSeconds(2));
            var first=f.page(null,2);
            assertThat(ids(first)).containsExactly(newest,middle);
            var second=f.page(first.nextCursor(),2);
            assertThat(ids(second)).containsExactly(oldest);assertThat(second.nextCursor()).isNull();
            // The old native array and its before timestamp remain unchanged.
            var legacyFirst=f.legacy(null,2);
            assertThat(legacyFirst).extracting(FriendRequestEntity::getId).containsExactly(newest,middle);
            assertThat(f.legacy(legacyFirst.getLast().getCreatedAt(),2))
                    .extracting(FriendRequestEntity::getId).containsExactly(oldest);
        }
    }

    @Test void microsecondTiesAndMoreThanLimitCapContinueInExactDatabaseOrder(){
        try(var f=new Fixture()){
            Instant base=NOW.minusSeconds(1).plusNanos(123_450_000);
            int max=PropertiesFixture.defaults().limits().pageSizeMax();
            var expected=new ArrayList<Expected>();
            for(int i=0;i<max+3;i++){
                Instant at=base.plusNanos((i%4)*1000L);
                expected.add(new Expected(f.seed(at),at));
            }
            var all=expected.stream().sorted(Comparator.comparing(Expected::at)
                    .thenComparing(value->value.id().toString()).reversed()).map(Expected::id).toList();
            var first=f.page(null,max+50);
            assertThat(first.items()).hasSize(max);assertThat(ids(first)).containsExactlyElementsOf(all.subList(0,max));
            assertThat(first.nextCursor()).isNotBlank();
            var second=f.page(first.nextCursor(),50);
            assertThat(ids(second)).containsExactlyElementsOf(all.subList(max,all.size()));
            assertThat(second.nextCursor()).isNull();
        }
    }

    @Test void continuationShowsCurrentPendingRowsAndNewerArrivalOnlyOnRefresh(){
        try(var f=new Fixture()){
            UUID firstId=f.seed(NOW),accepted=f.seed(NOW.minusSeconds(1)),
                    cancelled=f.seed(NOW.minusSeconds(2)),declined=f.seed(NOW.minusSeconds(3)),remaining=f.seed(NOW.minusSeconds(4));
            var first=f.page(null,1);assertThat(ids(first)).containsExactly(firstId);
            f.decide(accepted,FriendRequestEntity.State.ACCEPTED);
            f.decide(cancelled,FriendRequestEntity.State.CANCELLED);
            f.decide(declined,FriendRequestEntity.State.DECLINED);
            UUID arrived=f.seed(NOW.plusSeconds(1));
            // An incoming request to this same owner is never part of their outgoing tray.
            f.seed(UUID.randomUUID(),f.owner,NOW.minusSeconds(5),null);
            var older=f.page(first.nextCursor(),10);
            assertThat(ids(older)).containsExactly(remaining);assertThat(older.nextCursor()).isNull();
            assertThat(ids(f.page(null,10))).containsExactly(arrived,firstId,remaining);
        }
    }

    @Test void exactFullTerminalAndEmptyHaveNoContinuationOrFabricatedTotal(){
        try(var f=new Fixture()){
            var empty=f.page(null,20);
            assertThat(empty.items()).isEmpty();assertThat(empty.nextCursor()).isNull();assertThat(empty.totalCount()).isNull();
            UUID newest=f.seed(NOW),older=f.seed(NOW.minusSeconds(1));
            var exact=f.page(null,2);
            assertThat(ids(exact)).containsExactly(newest,older);
            assertThat(exact.nextCursor()).isNull();assertThat(exact.totalCount()).isNull();
            var clamped=f.page(null,0);assertThat(ids(clamped)).containsExactly(newest);
            assertThat(clamped.nextCursor()).isNotBlank();
        }
    }

    @Test void expiredOwnCursorRequiresExplicitFreshQueueAndSameReceiptShape(){
        try(var f=new Fixture()){
            UUID addressee=UUID.randomUUID();
            UUID newest=f.seed(f.owner,addressee,NOW,"A note");
            UUID older=f.seed(f.owner,UUID.randomUUID(),NOW.minusSeconds(1),null);
            var first=f.page(null,1);
            assertThat(first.items()).containsExactly(new RequestView(newest,addressee,"A note",NOW));
            assertThat(first.nextCursor()).isNotBlank();
            f.clock.time=NOW.plus(PropertiesFixture.defaults().cursor().ttl()).plusSeconds(1);
            assertThatThrownBy(()->f.page(first.nextCursor(),1))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            var refreshed=f.page(null,2);
            assertThat(ids(refreshed)).containsExactly(newest,older);
            assertThat(refreshed.items().getLast().message()).isNull();
            assertThat(refreshed.nextCursor()).isNull();
        }
    }

    @Test void switchingOwnQueueRequiresItsOwnFreshCursor(){
        try(var f=new Fixture()){
            UUID outNewest=f.seed(NOW),outOlder=f.seed(NOW.minusSeconds(1));
            UUID inNewest=f.seed(UUID.randomUUID(),f.owner,NOW,null),
                    inOlder=f.seed(UUID.randomUUID(),f.owner,NOW.minusSeconds(1),null);
            var out=f.page(null,1);var in=f.incomingPage(null,1);
            assertThat(ids(out)).containsExactly(outNewest);assertThat(ids(in)).containsExactly(inNewest);
            assertThat(out.nextCursor()).isNotBlank();assertThat(in.nextCursor()).isNotBlank();
            assertThatThrownBy(()->f.page(in.nextCursor(),1))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            assertThatThrownBy(()->f.incomingPage(out.nextCursor(),1))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            assertThat(ids(f.page(out.nextCursor(),1))).containsExactly(outOlder);
            assertThat(ids(f.incomingPage(in.nextCursor(),1))).containsExactly(inOlder);
        }
    }

    private record Expected(UUID id,Instant at){}
    private static List<UUID> ids(Page<RequestView> page){return page.items().stream().map(RequestView::requestId).toList();}
    private static final class AdjustableClock extends Clock {
        private Instant time=NOW;
        @Override public ZoneId getZone(){return ZoneOffset.UTC;}
        @Override public Clock withZone(ZoneId zone){return this;}
        @Override public Instant instant(){return time;}
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID();
        final List<UUID> rows=new ArrayList<>();
        final NexoraPrincipal actor=new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of(),null,null,"en","IN");
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx;
        final FriendRequestRepository requests;
        final FriendRequestService legacy;
        final AdjustableClock clock=new AdjustableClock();
        final OutgoingFriendRequestPageController controller;
        final com.nexora.socialgraph.web.IncomingFriendRequestPageController incomingController;

        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(FriendRequestEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);
            manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            requests=new JpaRepositoryFactory(em).getRepository(FriendRequestRepository.class);
            legacy=new FriendRequestService(requests,mock(FriendshipRepository.class),mock(CloseFriendRepository.class),
                    mock(PrivacyDecisionService.class),mock(RateLimiter.class),mock(DomainEventPublisher.class),
                    PropertiesFixture.defaults(),Clock.fixed(NOW,ZoneOffset.UTC),mock(GraphCounterStore.class));
            var props=PropertiesFixture.defaults();
            controller=new OutgoingFriendRequestPageController(new OutgoingFriendRequestPageService(
                    requests,new SignedCursor(props,clock),clock,props));
            incomingController=new com.nexora.socialgraph.web.IncomingFriendRequestPageController(
                    new IncomingFriendRequestPageService(requests,new SignedCursor(props,clock),clock,props));
        }
        UUID seed(Instant when){return seed(owner,UUID.randomUUID(),when,"Ordinary request");}
        UUID seed(UUID requester,UUID addressee,Instant when,String message){
            UUID id=UUID.randomUUID();rows.add(id);
            tx.executeWithoutResult(s->em.persist(new FriendRequestEntity(id,requester,addressee,message,when)));
            return id;
        }
        void decide(UUID id,FriendRequestEntity.State state){
            tx.executeWithoutResult(s->requests.findById(id).orElseThrow().decide(state,NOW.plusSeconds(1)));
        }
        Page<RequestView> page(String cursor,int limit){
            CurrentPrincipal.set(actor);
            try{return tx.execute(s->controller.outgoingFriendRequestsPage(cursor,limit));}
            finally{CurrentPrincipal.clear();}
        }
        Page<RequestView> incomingPage(String cursor,int limit){
            CurrentPrincipal.set(actor);
            try{return tx.execute(t->incomingController.incomingFriendRequestsPage(cursor,limit));}
            finally{CurrentPrincipal.clear();}
        }
        List<FriendRequestEntity> legacy(Instant before,int limit){
            return tx.execute(s->legacy.outgoing(actor,before,limit));
        }
        @Override public void close(){
            try{rows.forEach(id->jdbc.update("DELETE FROM socialgraph_friend_request WHERE id=?",id));}
            finally{emf.close();}
        }
    }
}
