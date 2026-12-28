package com.nexora.feed.domain;
import com.nexora.feed.api.FeedKind;
import com.nexora.feed.infrastructure.NegativeSignalRepository;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostAccess;
import com.nexora.posts.domain.PostEntity;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class FeedNegativeSignalDbTest {
    static final Instant NOW=Instant.parse("2026-12-29T00:00:00Z");
    @Test void samePostRepeatIsOneIntent() {
        try(var f=new Fixture()) {
            f.signal(f.first,NOW);
            f.signal(f.first,NOW.plusSeconds(1));
            assertThat(f.count(NOW.plusSeconds(1))).isOne();
            verify(f.experiment, times(1)).negativeSignal(RankingVariant.CONTROL, NegativeSignalEntity.Signal.NOT_INTERESTED);
        }
    }
    @Test void distinctPostIntentCountsSeparately() {
        try(var f=new Fixture()) {
            f.signal(f.first,NOW);
            f.signal(f.second,NOW.plusSeconds(1));
            assertThat(f.count(NOW.plusSeconds(1))).isEqualTo(2);
        }
    }
    @Test void oldIntentExpiresAndFreshOneStillCounts() {
        try(var f=new Fixture()) {
            f.signal(f.first,NOW);
            Instant future=NOW.plus(Duration.ofDays(90)).plusSeconds(1);
            assertThat(f.count(future)).isZero();
            f.signal(f.first,future);
            assertThat(f.count(future)).isOne();
        }
    }
    @Test void simultaneousSamePostIntentCountsOnce() throws Exception {
        try(var f=new Fixture(); var pool=Executors.newFixedThreadPool(2)) {
            var first=pool.submit(()->f.signal(f.first,NOW));
            var second=pool.submit(()->f.signal(f.first,NOW));
            first.get(30,TimeUnit.SECONDS);
            second.get(30,TimeUnit.SECONDS);
            assertThat(f.count(NOW)).isOne();
            verify(f.experiment, times(1)).negativeSignal(RankingVariant.CONTROL, NegativeSignalEntity.Signal.NOT_INTERESTED);
        }
    }
    @Test void legacyAuthorOnlyRemainsSeparateIntent() {
        try(var f=new Fixture()) {
            f.authorOnly(NOW);
            f.authorOnly(NOW.plusSeconds(1));
            assertThat(f.count(NOW.plusSeconds(1))).isEqualTo(2);
        }
    }
    @Test void exactNinetyDayBoundaryAllowsFreshIntent() {
        try(var f=new Fixture()) {
            f.signal(f.first,NOW);
            var boundary=NOW.plus(FeedService.NEGATIVE_SIGNAL_WINDOW);
            assertThat(f.count(boundary)).isZero();
            f.signal(f.first,boundary);
            assertThat(f.count(boundary)).isOne();
        }
    }
    static final class Fixture implements AutoCloseable {
        final UUID author=UUID.randomUUID(),first=UUID.randomUUID(),second=UUID.randomUUID();
        final NexoraPrincipal viewer=new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en",null);
        final org.hibernate.SessionFactory emf;
        final TransactionTemplate tx;
        final NegativeSignalRepository signals;
        final PostAccess posts=mock(PostAccess.class);
        final RankingVariantSelector variants=mock(RankingVariantSelector.class);
        final FeedExperimentRecorder experiment=mock(FeedExperimentRecorder.class);
        Fixture() {
            var ds=ThrowawayPostgres.dataSource();
            var cfg=new Configuration().addAnnotatedClass(NegativeSignalEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            signals=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf)).getRepository(NegativeSignalRepository.class);
            when(variants.experimentEnabled()).thenReturn(true);
            when(variants.variantFor(viewer)).thenReturn(RankingVariant.CONTROL);
            for(var id:List.of(first,second))when(posts.resolveForActor(viewer,id))
                    .thenReturn(Optional.of(new PostAccess.PostFacts(id,author,PostEntity.ReplySettings.EVERYONE)));
        }
        void signal(UUID id, Instant now) {
            signal(id,null,now);
        }
        void authorOnly(Instant now) {
            signal(null,author,now);
        }
        void signal(UUID id, UUID authorId, Instant now) {
            var service=new FeedService(null,null,signals,null,posts,null,null,null,null,null,null,
                    PropertiesFixture.defaults(),Clock.fixed(now,ZoneOffset.UTC),null,null,null,null,null,null,
                    variants,experiment,null,null);
            tx.executeWithoutResult(s->service.recordNegativeSignal(viewer,NegativeSignalEntity.Signal.NOT_INTERESTED,id,authorId,FeedKind.HOME));
        }
        long count(Instant now) {
            return tx.execute(s->signals.notInterestedCounts(viewer.userId(),List.of(author),now.minus(FeedService.NEGATIVE_SIGNAL_WINDOW)))
                    .stream().mapToLong(r->((Number)r[1]).longValue()).sum();
        }
        @Override public void close(){emf.close();}
    }
}
