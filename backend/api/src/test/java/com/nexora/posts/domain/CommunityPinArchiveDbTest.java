package com.nexora.posts.domain;

import com.nexora.communities.api.CommunityVisibility;
import com.nexora.communities.domain.*;
import com.nexora.communities.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.moderation.api.RestrictionCheck;
import com.nexora.pages.api.PageAccess;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.config.EffectiveLimits;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.event.OutboxEventRepository;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.LinkGuard;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.posts.api.PostView;
import com.nexora.posts.infrastructure.*;
import com.nexora.privacy.api.PrivacyDecisionService;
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
import static org.mockito.Mockito.*;

/** Real synthetic archive/restore and community pin lifecycle under the existing post row lock. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class CommunityPinArchiveDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00Z");

    @Test void archiveFreesSelectedPinAndRestoreNeverExceedsLiveCapOrRetiresNewPinOnReplay() {
        try(var f=new Fixture()){
            UUID a=f.post(),b=f.post(),c=f.post(),d=f.post();
            f.pin(a);f.pin(b);f.pin(c);
            assertThat(f.archive(a).archivedAt()).isEqualTo(NOW);
            f.pin(d);
            var restored=f.restore(a);
            assertThat(restored.id()).isEqualTo(a);
            assertThat(restored.archivedAt()).isNull();
            assertThat(restored.state()).isEqualTo("PUBLISHED");
            assertThat(f.pinIds()).containsExactlyInAnyOrder(b,c,d);
            code(ErrorCode.VALIDATION_FAILED,()->f.pin(a));
            f.unpin(d);
            f.pin(a);
            // A repeated unarchive after an explicit new pin must not retire that new pin.
            f.restore(a);
            assertThat(f.pinIds()).containsExactlyInAnyOrder(a,b,c);
        }
    }

    @Test void restoringLegacyArchivedAssociationReleasesOnlyThatPin() {
        try(var f=new Fixture()){
            UUID old=f.post(),current=f.post();
            f.pin(current);
            f.legacyArchivedPin(old);
            var result=f.restore(old);
            assertThat(result.archivedAt()).isNull();
            assertThat(result.id()).isEqualTo(old);
            assertThat(f.pinIds()).containsExactly(current);
            assertThat(f.archivedEvents(old)).isZero();
        }
    }

    @Test void repeatedArchiveReleasesLegacyHiddenPinWithoutPublishingDuplicateEvent() {
        try(var f=new Fixture()){
            UUID old=f.post(),other=f.post();
            f.pin(other);
            f.legacyArchivedPin(old);
            var result=f.archive(old);
            assertThat(result.archivedAt()).isEqualTo(NOW);
            assertThat(f.pinIds()).containsExactly(other);
            assertThat(f.archivedEvents(old)).isZero();
        }
    }

    @Test void currentPinThenArchiveSerializesAndReleasesOnlySelectedPost() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID post=f.post(),other=f.post();
            f.pin(other);
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var pin=pool.submit(()->f.tx.executeWithoutResult(s->{
                f.pins.pin(f.owner,f.community,post);
                held.countDown();await(release);
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var archive=pool.submit(()->f.archive(post));
                assertThatThrownBy(()->archive.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                pin.get(30,TimeUnit.SECONDS);
                assertThat(archive.get(30,TimeUnit.SECONDS).archivedAt()).isEqualTo(NOW);
                assertThat(f.pinIds()).containsExactly(other);
                assertThat(f.archivedEvents(post)).isOne();
            }finally{release.countDown();}
        }
    }

    @Test void archiveFirstRefusesLaterPinOnCurrentArchivedPost() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)){
            UUID post=f.post();
            var held=new CountDownLatch(1);var release=new CountDownLatch(1);
            var archive=pool.submit(()->f.tx.execute(s->{
                var result=f.posts.archive(f.author,post);
                held.countDown();await(release);return result;
            }));
            try{
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                var pin=pool.submit(()->f.pin(post));
                assertThatThrownBy(()->pin.get(500,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(archive.get(30,TimeUnit.SECONDS).archivedAt()).isEqualTo(NOW);
                assertThatThrownBy(()->pin.get(30,TimeUnit.SECONDS)).isInstanceOfSatisfying(
                        ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(
                                NexoraException.class,n->assertThat(n.code()).isEqualTo(ErrorCode.POST_NOT_FOUND)));
                assertThat(f.pinIds()).isEmpty();
            }finally{release.countDown();}
        }
    }

    private static void code(ErrorCode expected,Runnable operation){
        assertThatThrownBy(operation::run).isInstanceOfSatisfying(NexoraException.class,
                e->assertThat(e.code()).isEqualTo(expected));
    }

    private static void await(CountDownLatch gate){
        try{if(!gate.await(25,TimeUnit.SECONDS))throw new AssertionError("fixture timeout");}
        catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}
    }

    private static NexoraPrincipal principal(){
        return new NexoraPrincipal(UUID.randomUUID(),UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID community=UUID.randomUUID();
        final NexoraPrincipal owner=principal(),author=principal();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PostService posts;
        final CommunityPinService pins;

        @SuppressWarnings("unchecked")
        Fixture(){
            var ds=ThrowawayPostgres.dataSource();
            jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(CommunityEntity.class)
                    .addAnnotatedClass(MembershipEntity.class).addAnnotatedClass(BanEntity.class)
                    .addAnnotatedClass(ModerationLogEntity.class).addAnnotatedClass(PostEntity.class)
                    .addAnnotatedClass(PostEntityRef.class).addAnnotatedClass(CommunityPinEntity.class)
                    .addAnnotatedClass(OutboxEvent.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx=new TransactionTemplate(manager);
            var factory=new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var communities=factory.getRepository(CommunityRepository.class);
            var memberships=factory.getRepository(MembershipRepository.class);
            var clock=Clock.fixed(NOW,ZoneOffset.UTC);
            var access=new CommunityAccessImpl(communities,memberships,factory.getRepository(BanRepository.class),clock);
            var recorder=new CommunityModerationRecorderImpl(new CommunityModerationLog(
                    factory.getRepository(ModerationLogRepository.class),clock));
            var postRepo=factory.getRepository(PostRepository.class);
            var props=PropertiesFixture.defaults();
            var limits=mock(EffectiveLimits.class);
            when(limits.current()).thenReturn(props.limits());
            var accounts=mock(AccountDirectory.class);
            when(accounts.findById(any(UUID.class))).thenAnswer(call->Optional.of(new AccountDirectory.Account(
                    call.getArgument(0),"fixture","Fixture",NexoraPrincipal.AccountState.ACTIVE,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS,"en","UTC","ROW",null,false,false)));
            var events=new DomainEventPublisher(factory.getRepository(OutboxEventRepository.class),
                    new PlatformConfiguration().nexoraObjectMapper(),clock);
            posts=new PostService(postRepo,factory.getRepository(PostEntityRefRepository.class),
                    mock(CustomAudienceMemberRepository.class),mock(PostMediaRepository.class),mock(PostEntityExtractor.class),
                    mock(PrivacyDecisionService.class),new VisibilityEvaluator(),mock(PostVisibility.class),
                    accounts,mock(ViewerReactions.class),mock(MediaAccess.class),mock(RestrictionCheck.class),
                    mock(BookmarkRepository.class),mock(PollService.class),mock(RateLimiter.class),events,
                    access,mock(PageAccess.class),clock,props,limits,mock(HashtagStore.class),mock(SocialGraph.class),
                    new SignedCursor(props,clock),new PostSchedulingProperties(true,null,null,0,0,null),
                    mock(LinkGuard.class),mock(ObjectProvider.class),mock(LinkPreviewStore.class),mock(LinkPreviewEnqueuer.class));
            pins=new CommunityPinService(factory.getRepository(CommunityPinRepository.class),postRepo,
                    mock(PostService.class),access,recorder,new CommunityPinProperties(3),clock);
            tx.executeWithoutResult(s->{
                communities.saveAndFlush(CommunityEntity.create(community,"fixture-"+community,"Fixture",null,
                        CommunityVisibility.PUBLIC,null,owner.userId(),false,false,true,NOW));
                memberships.save(MembershipEntity.owner(community,owner.userId(),NOW));
                memberships.save(MembershipEntity.member(community,author.userId(),NOW));
            });
        }

        UUID post(){
            UUID id=UUID.randomUUID();
            jdbc.update("INSERT INTO posts_post(id,author_id,community_id,body,audience) VALUES (?,?,?,'Synthetic fixture','PUBLIC')",
                    id,author.userId(),community);
            return id;
        }

        void legacyArchivedPin(UUID id){
            jdbc.update("UPDATE posts_post SET archived_at=? WHERE id=?",java.sql.Timestamp.from(NOW),id);
            jdbc.update("INSERT INTO posts_community_pin(community_id,post_id,pinned_by,pinned_at) VALUES (?,?,?,?)",
                    community,id,owner.userId(),java.sql.Timestamp.from(NOW));
        }

        void pin(UUID id){tx.executeWithoutResult(s->pins.pin(owner,community,id));}
        void unpin(UUID id){tx.executeWithoutResult(s->pins.unpin(owner,community,id));}
        PostView archive(UUID id){return tx.execute(s->posts.archive(author,id));}
        PostView restore(UUID id){return tx.execute(s->posts.unarchive(author,id));}

        List<UUID> pinIds(){
            return jdbc.queryForList("SELECT post_id FROM posts_community_pin WHERE community_id=?",UUID.class,community);
        }

        int archivedEvents(UUID id){
            return jdbc.queryForObject("SELECT count(*) FROM platform_outbox_event WHERE event_type='posts.PostArchived' AND payload->>'postId'=?",
                    Integer.class,id.toString());
        }

        @Override public void close(){
            for(UUID post:jdbc.queryForList("SELECT id FROM posts_post WHERE community_id=?",UUID.class,community)){
                jdbc.update("DELETE FROM platform_outbox_event WHERE payload->>'postId'=?",post.toString());
            }
            jdbc.update("DELETE FROM posts_post WHERE community_id=?",community);
            jdbc.update("DELETE FROM communities_community WHERE id=?",community);
            emf.close();
        }
    }
}
