package com.nexora.profiles.domain;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.BirthDates;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.*;
import com.nexora.profiles.infrastructure.*;
import com.nexora.socialgraph.api.*;
import com.nexora.testing.ThrowawayPostgres;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.*;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
/** Ordinary same-owner sparse profile edits against the real optional profile row. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ProfileSparseEditDbTest {
    @Test void existingOwnProfileBioThenWorkplaceRemainBoth() throws Exception { edits(true,true); }
    @Test void existingOwnProfileWorkplaceThenBioRemainBoth() throws Exception { edits(true,false); }
    @Test void initialOwnProfileBioThenWorkplaceRemainBoth() throws Exception { edits(false,true); }
    @Test void initialOwnProfileWorkplaceThenBioRemainBoth() throws Exception { edits(false,false); }

    private static void edits(boolean existing,boolean bioFirst) throws Exception {
        try(var f=new Fixture(existing); var pool=Executors.newFixedThreadPool(2)) {
            var committedLater=new CountDownLatch(1);
            var release=new CountDownLatch(1);
            var secondStarted=new CountDownLatch(1);
            var first=pool.submit(()->f.tx.execute(s->{
                var receipt=f.edit(bioFirst?Optional.of("A normal bio"):Optional.empty(),
                        bioFirst?Optional.empty():Optional.of("A normal workplace"));
                committedLater.countDown();
                await(release);
                return receipt;
            }));
            try {
                assertThat(committedLater.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(()->{
                    secondStarted.countDown();
                    return f.edit(bioFirst?Optional.empty():Optional.of("A normal bio"),
                            bioFirst?Optional.of("A normal workplace"):Optional.empty());
                });
                assertThat(secondStarted.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(()->second.get(400,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                var firstReceipt=first.get(30,TimeUnit.SECONDS);
                var secondReceipt=second.get(30,TimeUnit.SECONDS);
                if(bioFirst) assertThat(firstReceipt.bio()).isEqualTo("A normal bio");
                else assertThat(firstReceipt.workplace()).isEqualTo("A normal workplace");
                assertThat(secondReceipt.bio()).isEqualTo("A normal bio");
                assertThat(secondReceipt.workplace()).isEqualTo("A normal workplace");
                var current=f.tx.execute(s->f.actual.findById(f.owner).orElseThrow());
                assertThat(current.getBio()).isEqualTo("A normal bio");
                assertThat(current.getWorkplace()).isEqualTo("A normal workplace");
                assertThat(f.jdbc.queryForObject("SELECT count(*) FROM profiles_profile WHERE user_id=?",Long.class,f.owner)).isOne();
            } finally {release.countDown();}
        }
    }
    private static void await(CountDownLatch latch) {
        try { if(!latch.await(20,TimeUnit.SECONDS)) throw new AssertionError("fixture timeout"); }
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }
    @Test void sequentialSparseEditsPreserveAbsentFields() {
        try(var f=new Fixture(true)) {
            f.edit(Optional.of("A normal bio"),Optional.empty());
            var second=f.edit(Optional.empty(),Optional.of("A normal workplace"));
            assertThat(second.bio()).isEqualTo("A normal bio");
            assertThat(second.workplace()).isEqualTo("A normal workplace");
        }
    }
    static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID();
        final NexoraPrincipal principal=new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(),Set.of(),
                NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of(),null,null,"en",null);
        final org.hibernate.SessionFactory emf;
        final JdbcTemplate jdbc; final TransactionTemplate tx;
        final ProfileRepository actual; final ProfileService service;
        Fixture(boolean existing) {
            var ds=ThrowawayPostgres.dataSource(); jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(ProfileEntity.class).addAnnotatedClass(ProfileLinkEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate"); emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf); manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            actual=factory.getRepository(ProfileRepository.class);
            var links=factory.getRepository(ProfileLinkRepository.class);
            var accounts=mock(AccountDirectory.class); var privacy=mock(PrivacyDecisionService.class); var social=mock(SocialGraph.class);
            when(accounts.findById(owner)).thenReturn(Optional.of(new AccountDirectory.Account(owner,"fixture","Fixture",
                    NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.AgeBand.ADULT_18_PLUS,"en","UTC","ROW",null,false,false)));
            when(privacy.canViewProfile(any(),any())).thenReturn(PrivacyDecision.allow());
            when(privacy.relationshipFor(any(),any())).thenReturn(Relationship.ownAccount(owner));
            when(privacy.settingsOf(owner)).thenReturn(PrivacySettings.defaults(owner,false));
            when(social.counts(owner)).thenReturn(new SocialGraph.Counts(0,0,0));
            BirthDates dates=id->Optional.empty();
            service=new ProfileService(actual,accounts,privacy,social,mock(com.nexora.media.api.MediaAccess.class),
                    Clock.fixed(Instant.parse("2026-12-30T00:00:00Z"),ZoneOffset.UTC),mock(DomainEventPublisher.class),
                    ProfileCache.uncached(),links,dates);
            if(existing)jdbc.update("INSERT INTO profiles_profile(user_id,bio,workplace) VALUES (?,null,null)",owner);
        }
        com.nexora.profiles.api.ProfileView edit(Optional<String> bio,Optional<String> workplace){
            return tx.execute(s->service.update(principal,Optional.empty(),bio,Optional.empty(),Optional.empty(),
                    Optional.empty(),workplace,Optional.empty(),ProfileService.ImageChange.KEEP,ProfileService.ImageChange.KEEP,
                    Optional.empty(),Optional.empty()));
        }
        @Override public void close(){jdbc.update("DELETE FROM profiles_profile WHERE user_id=?",owner);emf.close();}
    }
}
