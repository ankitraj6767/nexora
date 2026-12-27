package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationPreferenceCheck;
import com.nexora.notifications.infrastructure.NotificationGroupStore;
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

/** Actual own tray continuation must never anchor a row withheld by current actor visibility. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class NotificationVisibleBoundaryDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void completeCurrentBlockSetDoesNotCrowdPermittedSystemNoticeOutOfBoundedPage(){
        try(var f=new Fixture()){
            UUID visible=f.note(1,f.owner,null,NotificationCategory.SECURITY_ALERT);
            for(int i=2;i<=8;i++)f.note(i,f.owner,f.blocked,NotificationCategory.FOLLOW);
            f.completeSnapshot();
            var first=f.page(f.owner,Set.of(),null,1);
            assertThat(first.items()).extracting(NotificationEntity::getId).containsExactly(visible);
            assertThat(first.nextCursor()).isNull();assertThat(first.totalCount()).isNull();
        }
    }

    @Test void mixedVisibleAndWithheldCandidatesHaveOnlyCurrentVisibleBoundary(){
        try(var f=new Fixture()){
            UUID firstId=f.note(6,f.owner,f.allowed,NotificationCategory.FOLLOW);
            for(int i=3;i<=5;i++)f.note(i,f.owner,f.blocked,NotificationCategory.FOLLOW);
            UUID secondId=f.note(2,f.owner,f.allowed,NotificationCategory.FOLLOW);
            f.note(1,f.owner,f.blocked,NotificationCategory.FOLLOW);
            f.incompleteSnapshot();
            var first=f.page(f.owner,Set.of(),null,1);
            assertThat(first.items()).extracting(NotificationEntity::getId).containsExactly(firstId);
            assertThat(first.nextCursor()).isNotBlank();
            var boundary=f.cursors.decode(first.nextCursor(),f.owner,"notifications.page",
                    SignedCursor.filterHash(List.of())).orElseThrow();
            assertThat(boundary.lastId()).isEqualTo(firstId);
            var second=f.page(f.owner,Set.of(),first.nextCursor(),1);
            assertThat(second.items()).extracting(NotificationEntity::getId).containsExactly(secondId);
            if (second.nextCursor()!=null) {
                var nextBoundary=f.cursors.decode(second.nextCursor(),f.owner,"notifications.page",
                        SignedCursor.filterHash(List.of())).orElseThrow();
                assertThat(nextBoundary.lastId()).isEqualTo(secondId);
                var last=f.page(f.owner,Set.of(),second.nextCursor(),1);
                assertThat(last.items()).isEmpty();assertThat(last.nextCursor()).isNull();
            }
        }
    }

    @Test void entirelyWithheldWindowWithoutSafeAnchorIsNotFalseEmptyExhaustion(){
        try(var f=new Fixture()){
            f.note(1,f.owner,f.allowed,NotificationCategory.FOLLOW);
            for(int i=2;i<=8;i++)f.note(i,f.owner,f.blocked,NotificationCategory.FOLLOW);
            f.incompleteSnapshot();
            assertThatThrownBy(()->f.page(f.owner,Set.of(),null,1)).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
            // The existing legacy array read remains available and still applies current row visibility.
            List<NotificationEntity> legacy=f.tx.execute(s->f.service.list(principal(f.owner),Set.of(),null,1));
            assertThat(legacy).isEmpty();
        }
    }

    @Test void ordinaryCurrentTiesSystemAlertsAndOwnerFilterBindingRemainExact(){
        try(var f=new Fixture()){
            UUID high=f.note(3,f.owner,f.allowed,NotificationCategory.FRIEND_REQUEST);
            UUID low=f.note(2,f.owner,null,NotificationCategory.SECURITY_ALERT);
            f.note(4,f.other,f.allowed,NotificationCategory.FRIEND_REQUEST);
            f.completeSnapshot();
            var first=f.page(f.owner,Set.of(),null,1);
            assertThat(first.items()).extracting(NotificationEntity::getId).containsExactly(high);
            assertThat(first.nextCursor()).isNotBlank();
            assertThatThrownBy(()->f.page(f.other,Set.of(),first.nextCursor(),1)).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            assertThatThrownBy(()->f.page(f.owner,Set.of(NotificationCategory.FRIEND_REQUEST),first.nextCursor(),1)).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            var second=f.page(f.owner,Set.of(),first.nextCursor(),1);
            assertThat(second.items()).extracting(NotificationEntity::getId).containsExactly(low);
            assertThat(second.nextCursor()).isNull();
        }
    }

    @Test void completeCategoryPrefilterPreservesExactFiltersAndTiedContinuation(){
        try(var f=new Fixture()){
            UUID firstId=f.note(3,f.owner,f.allowed,NotificationCategory.FRIEND_REQUEST);
            UUID secondId=f.note(2,f.owner,f.allowed,NotificationCategory.FRIEND_REQUEST);
            f.note(1,f.owner,null,NotificationCategory.SECURITY_ALERT);
            for(int i=4;i<=9;i++)f.note(i,f.owner,f.blocked,NotificationCategory.FRIEND_REQUEST);
            f.completeSnapshot();
            var selected=Set.of(NotificationCategory.FRIEND_REQUEST);
            var first=f.page(f.owner,selected,null,1);
            assertThat(first.items()).extracting(NotificationEntity::getId).containsExactly(firstId);
            assertThat(first.nextCursor()).isNotBlank();
            var second=f.page(f.owner,selected,first.nextCursor(),1);
            assertThat(second.items()).extracting(NotificationEntity::getId).containsExactly(secondId);
            assertThat(second.nextCursor()).isNull();
        }
    }

    @Test void snapshotUnavailableStillUsesCurrentRowGateAndDoesNotExposeWithheldBoundary(){
        try(var f=new Fixture()){
            UUID visible=f.note(2,f.owner,f.allowed,NotificationCategory.FOLLOW);
            f.note(3,f.owner,f.blocked,NotificationCategory.FOLLOW);
            when(f.graph.blockSnapshot(f.owner)).thenThrow(new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE));
            var page=f.page(f.owner,Set.of(),null,1);
            assertThat(page.items()).extracting(NotificationEntity::getId).containsExactly(visible);
            assertThat(page.nextCursor()).isNull();
        }
    }

    @Test void currentRowGateStillWithholdsActorWhenSnapshotNoLongerIncludesCurrentBlock(){
        try(var f=new Fixture()){
            UUID visible=f.note(2,f.owner,f.allowed,NotificationCategory.FOLLOW);
            f.note(3,f.owner,f.blocked,NotificationCategory.FOLLOW);
            when(f.graph.blockSnapshot(f.owner)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(UUID.randomUUID()),true));
            var page=f.page(f.owner,Set.of(),null,1);
            assertThat(page.items()).extracting(NotificationEntity::getId).containsExactly(visible);
            assertThat(page.nextCursor()).isNull();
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
                UUID viewer=call.getArgument(0);Collection<UUID> candidates=call.getArgument(1);
                return viewer.equals(owner)&&candidates.contains(blocked)?Set.of(blocked):Set.of();
            });
            service=new NotificationService(rows,mock(NotificationGroupStore.class),mock(PairBudgetStore.class),
                    mock(NotificationPreferenceCheck.class),graph,mock(RealtimeBus.class),props,clock,
                    mock(NotificationDeliveryService.class),mock(MutedKeywords.class),mock(InteractionLimits.class),List.of());
        }
        void completeSnapshot(){when(graph.blockSnapshot(owner)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(blocked),true));}
        void incompleteSnapshot(){when(graph.blockSnapshot(owner)).thenReturn(new SocialGraph.BlockSnapshot(Set.of(),false));}
        UUID note(long number,UUID recipient,UUID actor,NotificationCategory category){
            UUID id=new UUID(prefix,number);
            tx.executeWithoutResult(s->rows.save(new NotificationEntity(id,recipient,category,actor,
                    actor==null?null:"USER",actor,null,NOW)));
            return id;
        }
        Page<NotificationEntity> page(UUID viewer,Set<NotificationCategory> categories,String cursor,int limit){
            return tx.execute(s->service.listPage(principal(viewer),categories,cursor,limit));
        }
        @Override public void close(){
            jdbc.update("DELETE FROM notifications_notification WHERE recipient_id IN (?,?)",owner,other);emf.close();
        }
    }
}
