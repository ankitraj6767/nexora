package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityAccess;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.domain.UserEntity;
import com.nexora.identity.domain.UserRoleEntity;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.media.api.MediaAccess;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.account.AccountExport;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.infrastructure.*;
import com.nexora.privacy.api.*;
import com.nexora.privacy.domain.VisibilityEvaluator;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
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

import java.time.*;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** Actual disposable identity, post, durable receipt and outbox rows. No real provider calls. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class TextPostCreateOnceDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @Test
    void simultaneousSameKeyCreatesOnePostReceiptAndOutboxThenChangedPostCannotReplay() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            UUID key=key(NOW,1);
            var wrote = new CountDownLatch(1);
            var started = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var first=pool.submit(() -> f.tx.execute(s -> {
                var result=f.service.create(f.actor,key,command("  Fixture text  "));
                wrote.countDown();await(release);return result;
            }));
            try {
                assertThat(wrote.await(20,TimeUnit.SECONDS)).isTrue();
                var second=pool.submit(() -> {started.countDown();return f.create(key,"  Fixture text  ");});
                assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> second.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                var original=first.get(30,TimeUnit.SECONDS);
                var repeat=second.get(30,TimeUnit.SECONDS);
                assertThat(repeat.id()).isEqualTo(original.id());
                assertThat(repeat.body()).isEqualTo("Fixture text");
                assertThat(repeat.audience()).isEqualTo(original.audience());
                assertThat(f.postCount()).isOne();assertThat(f.receiptCount()).isOne();assertThat(f.createdEvents()).isOne();
                verify(f.rate).consumeOrThrow(RateLimitPolicy.POST_CREATE,RateLimiter.userKey(f.owner));
                code(ErrorCode.CONFLICT,()->f.create(key,"Different fixture"));
                assertThat(f.postCount()).isOne();assertThat(f.createdEvents()).isOne();

                // A distinct, intentional create remains a different post, even with the same words.
                var another=f.create(key(NOW,2),"  Fixture text  ");
                assertThat(another.id()).isNotEqualTo(original.id());
                assertThat(f.postCount()).isEqualTo(2);assertThat(f.receiptCount()).isEqualTo(2);
                assertThat(f.createdEvents()).isEqualTo(2);

                f.tx.execute(s -> f.postsService.edit(f.actor,original.id(),"Changed fixture"));
                code(ErrorCode.CONFLICT,()->f.create(key,"  Fixture text  "));
                f.tx.executeWithoutResult(s -> f.postsService.delete(f.actor,another.id()));
                code(ErrorCode.CONFLICT,()->f.create(key(NOW,2),"  Fixture text  "));
                // A retained receipt continues to refuse a deleted post during the key window, even after hard removal.
                f.jdbc.update("DELETE FROM posts_post WHERE id=? AND author_id=?",another.id(),f.owner);
                code(ErrorCode.CONFLICT,()->f.create(key(NOW,2),"  Fixture text  "));
                assertThat(f.receiptCount()).isEqualTo(2);assertThat(f.createdEvents()).isEqualTo(2);
            } finally {
                release.countDown();
            }
        }
    }

    @Test
    void rollbackIsAtomicAndExpiredKeyCannotBecomeNewAfterCleanup() {
        try(var f=new Fixture()) {
            UUID key=key(NOW,3);
            f.tx.executeWithoutResult(s -> {
                f.service.create(f.actor,key,command("Rollback fixture"));
                s.setRollbackOnly();
            });
            assertThat(f.postCount()).isZero();assertThat(f.receiptCount()).isZero();
            assertThat(f.createdEvents()).isZero();
            var accepted=f.create(key,"Rollback fixture");
            assertThat(accepted.id()).isNotNull();
            assertThat(f.postCount()).isOne();assertThat(f.receiptCount()).isOne();assertThat(f.createdEvents()).isOne();

            code(ErrorCode.VALIDATION_FAILED,()->f.create(UUID.randomUUID(),"Wrong key fixture"));
            code(ErrorCode.VALIDATION_FAILED,()->f.create(key(NOW.plusSeconds(301),5),"Future fixture"));
            code(ErrorCode.GONE,()->f.create(key(NOW.minus(Duration.ofHours(24)),6),"Old fixture"));
            code(ErrorCode.VALIDATION_FAILED,()->f.tx.execute(s->f.service.create(f.actor,key(NOW,7),
                    new TextPostCreateOnceService.TextCommand("Custom fixture",Audience.CUSTOM,null,true,"en"))));
            f.clock.now=NOW.plus(Duration.ofHours(24));
            code(ErrorCode.GONE,()->f.create(key,"Rollback fixture"));
            assertThat(f.store.purgeExpired(f.clock.instant(),500)).isOne();
            assertThat(f.receiptCount()).isZero();
            code(ErrorCode.GONE,()->f.create(key,"Rollback fixture"));
            assertThat(f.postCount()).isOne();assertThat(f.createdEvents()).isOne();
        }
    }

    @Test
    void schemaCapabilityAndExportErasureAreOwnerScoped() {
        try(var f=new Fixture()) {
            assertThat(new KeyedTextPostCreateSupport(false,f.jdbc).available()).isFalse();
            assertThat(new KeyedTextPostCreateSupport(true,f.jdbc).available()).isTrue();
            UUID key=key(NOW,8);
            var accepted=f.create(key,"Owner fixture");
            var otherActor=principal(f.other);
            var other=f.tx.execute(s->f.service.create(otherActor,key,command("Other fixture")));
            assertThat(other.id()).isNotEqualTo(accepted.id());
            var export=new PostAccountExport(new TableExporter(f.jdbc));
            var datasets=new HashMap<String,List<Map<String,?>>>();
            f.tx.executeWithoutResult(s -> export.export(f.owner,new AccountExport.Sink() {
                @Override public AccountExport.Dataset dataset(String name,String title,String description) {
                    var rows=new ArrayList<Map<String,?>>();datasets.put(name,rows);
                    return new AccountExport.Dataset() {
                        @Override public void row(Map<String,?> row) {rows.add(row);}
                        @Override public long rowCount(){return rows.size();}
                    };
                }
                @Override public void omit(String what,String why) {}
            }));
            assertThat(datasets.get("posts_text_create_receipts")).singleElement().satisfies(row -> {
                assertThat(row.keySet()).containsExactlyInAnyOrder("client_request_id","post_id","created_at","expires_at");
                assertThat(row.get("post_id")).isEqualTo(accepted.id());
                assertThat(row.get("client_request_id")).isEqualTo(key);
            });
            var erasure=new PostAccountErasure(new TableEraser(f.jdbc));
            assertThat(erasure.tablesCovered()).contains("posts_text_create_receipt");
            f.tx.executeWithoutResult(s->erasure.erase(f.owner));
            assertThat(f.receiptCount()).isZero();assertThat(f.postCount()).isZero();
            assertThat(f.store.find(f.other,key)).isPresent();
            Optional<PostEntity> otherPost = f.tx.execute(s->f.posts.findLive(other.id()));
            assertThat(otherPost).isPresent();
        }
    }

    private static TextPostCreateOnceService.TextCommand command(String text) {
        return new TextPostCreateOnceService.TextCommand(text,Audience.FRIENDS,
                PostEntity.ReplySettings.EVERYONE,true,"en");
    }
    private static UUID key(Instant issued,long suffix) {
        return new UUID((issued.toEpochMilli()<<16)|0x7000L,0x8000000000000000L|suffix);
    }
    private static NexoraPrincipal principal(UUID owner) {
        return new NexoraPrincipal(owner,UUID.randomUUID(),Set.of(),Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
    private static void code(ErrorCode expected,Runnable action) {
        assertThatThrownBy(action::run).isInstanceOfSatisfying(NexoraException.class,
                failure->assertThat(failure.code()).isEqualTo(expected));
    }
    private static void await(CountDownLatch latch) {
        try{if(!latch.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }
    private static final class MutableClock extends Clock {
        volatile Instant now=NOW;
        @Override public Instant instant(){return now;}
        @Override public ZoneId getZone(){return ZoneOffset.UTC;}
        @Override public Clock withZone(ZoneId zone){return Clock.fixed(now,zone);}
    }

    private static final class Fixture implements AutoCloseable {
        final UUID owner=UUID.randomUUID(),other=UUID.randomUUID();
        final NexoraPrincipal actor=principal(owner);
        final MutableClock clock=new MutableClock();
        final RateLimiter rate=mock(RateLimiter.class);
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PostRepository posts;
        final TextPostCreateReceiptStore store;
        final PostService postsService;
        final TextPostCreateOnceService service;

        @SuppressWarnings("unchecked")
        Fixture() {
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var config=new Configuration().addAnnotatedClass(PostEntity.class).addAnnotatedClass(PostEntityRef.class)
                    .addAnnotatedClass(UserEntity.class).addAnnotatedClass(UserRoleEntity.class).addAnnotatedClass(OutboxEvent.class);
            config.getProperties().put("hibernate.connection.datasource",ds);
            config.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=config.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            posts=factory.getRepository(PostRepository.class);
            var entities=factory.getRepository(PostEntityRefRepository.class);
            var users=factory.getRepository(UserRepository.class);
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            var accounts=mock(AccountDirectory.class);
            when(accounts.lockStateForSecurityChange(any(UUID.class))).thenAnswer(c->
                    users.lockStateForSecurityChange(c.getArgument(0)).map(NexoraPrincipal.AccountState::valueOf));
            when(accounts.findById(any(UUID.class))).thenAnswer(c->users.findById(c.getArgument(0))
                    .map(u->new AccountDirectory.Account(u.getId(),"fixture","Fixture",u.getState(),u.getAgeBand(),
                            "en","UTC","ROW",null,false,false)));
            var privacy=mock(PrivacyDecisionService.class);
            when(privacy.settingsOf(any(UUID.class))).thenAnswer(c->PrivacySettings.defaults(c.getArgument(0),false));
            var visibility=mock(PostVisibility.class);
            when(visibility.decide(any(),any())).thenReturn(PrivacyDecision.allow());
            var extractor=mock(PostEntityExtractor.class);
            when(extractor.extract(any(),any(),any())).thenReturn(new PostEntityExtractor.Extraction(List.of(),List.of()));
            var linkGuard=mock(LinkGuard.class);
            when(linkGuard.check(any(),any(),any())).thenReturn(new LinkGuard.Result(false,List.of()));
            var props=PropertiesFixture.defaults();var limits=mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var media=mock(MediaAccess.class);
            postsService=new PostService(posts,entities,mock(CustomAudienceMemberRepository.class),mock(PostMediaRepository.class),
                    extractor,privacy,new VisibilityEvaluator(),visibility,accounts,mock(ViewerReactions.class),media,
                    mock(RestrictionCheck.class),mock(BookmarkRepository.class),mock(PollService.class),rate,events,
                    mock(CommunityAccess.class),mock(PageAccess.class),clock,props,limits,mock(HashtagStore.class),
                    mock(SocialGraph.class),new SignedCursor(props,clock),new PostSchedulingProperties(true,null,null,0,0,null),
                    linkGuard,mock(ObjectProvider.class),mock(LinkPreviewStore.class),mock(LinkPreviewEnqueuer.class));
            store=new TextPostCreateReceiptStore(jdbc);
            service=new TextPostCreateOnceService(()->true,accounts,posts,postsService,store,clock);
            for(UUID user:List.of(owner,other)){
                String handle="txt"+user.toString().replace("-","").substring(0,18);
                jdbc.update("""
                        INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                        VALUES (?,?,?,?, 'ACTIVE','ADULT_18_PLUS','ROW')
                        """,user,handle,handle,"Fixture");
            }
        }
        com.nexora.posts.api.PostView create(UUID key,String body){return tx.execute(s->service.create(actor,key,command(body)));}
        int postCount(){return jdbc.queryForObject("SELECT count(*) FROM posts_post WHERE author_id=?",Integer.class,owner);}
        int receiptCount(){return jdbc.queryForObject("SELECT count(*) FROM posts_text_create_receipt WHERE owner_id=?",Integer.class,owner);}
        int createdEvents(){
            return jdbc.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE actor_id=? AND event_type=?",
                    Integer.class,owner,com.nexora.posts.api.PostCreated.TYPE);
        }
        @Override public void close(){
            for(UUID user:List.of(owner,other)){
                jdbc.update("DELETE FROM posts_text_create_receipt WHERE owner_id=?",user);
                jdbc.update("DELETE FROM platform_outbox_event WHERE actor_id=?",user);
                jdbc.update("DELETE FROM posts_post WHERE author_id=?",user);
                jdbc.update("DELETE FROM identity_user WHERE id=?",user);
            }
            emf.close();
        }
    }
}
