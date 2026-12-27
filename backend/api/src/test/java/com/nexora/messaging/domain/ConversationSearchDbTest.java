package com.nexora.messaging.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.api.ConversationView;
import com.nexora.messaging.infrastructure.*;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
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
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Current own normal conversation search over the exact inbox projection, using synthetic rows only. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ConversationSearchDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void groupTitleAndRenderedParticipantNamesHaveStableTiedPagination(){
        try(var f=new Fixture()){
            UUID a=f.group(2,"Alpha project",f.peer,true,false,NOW);
            UUID b=f.group(1,"Other project",f.named,true,false,NOW);
            f.group(3,"Alpha foreign",f.peer,false,false,NOW);
            f.group(4,"Alpha former",f.peer,true,true,NOW);
            f.group(5,"Other group",f.peer,true,false,NOW);
            Page<ConversationView> first=f.search(f.viewer,"  ALPHA ",null,1);
            assertThat(first.items()).extracting(ConversationView::id).containsExactly(a);
            assertThat(first.totalCount()).isNull();assertThat(first.nextCursor()).isNotBlank();
            var next=f.search(f.viewer,"alpha",first.nextCursor(),1);
            assertThat(next.items()).extracting(ConversationView::id).containsExactly(b);
            assertThat(next.nextCursor()).isNull();
            assertThat(f.search(f.viewer,"@alpha-peer",null,20).items()).extracting(ConversationView::id).containsExactly(b);
            assertThat(f.search(f.viewer,"viewer-only",null,20).items()).isEmpty();
            assertThatThrownBy(()->f.search(f.viewer,"different",first.nextCursor(),1))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            assertThatThrownBy(()->f.search(f.peer,"alpha",first.nextCursor(),1))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.INVALID_CURSOR));
            verify(f.rate,atLeastOnce()).consumeOrThrow(eq(RateLimitPolicy.MESSAGE_SEARCH),eq(RateLimiter.userKey(f.viewer)));
        }
    }

    @Test void directSearchKeepsIncomingRequestsOutButDoesNotExposeSenderDecision(){
        try(var f=new Fixture()){
            UUID direct=f.direct(1,f.peer,false);
            UUID pending=f.direct(2,f.named,true);
            assertThat(f.search(f.viewer,"ordinary",null,20).items()).extracting(ConversationView::id).containsExactly(direct);
            assertThat(f.search(f.viewer,"alpha",null,20).items()).isEmpty();
            var sender=f.search(f.named,"viewer-only",null,20);
            assertThat(sender.items()).extracting(ConversationView::id).containsExactly(pending);
            assertThat(sender.items().getFirst().request()).isNull();
            assertThat(f.search(f.outsider,"ordinary",null,20).items()).isEmpty();
        }
    }

    @Test void hiddenAndPreJoinMessageTextAreNotSearchTermsOrPreviewBoundaries(){
        try(var f=new Fixture()){
            UUID hidden=f.group(1,"Alpha hidden",f.peer,true,false,NOW);
            UUID pre=f.group(2,"Alpha prejoin",f.peer,true,false,NOW.plusNanos(10_000));
            f.tx.executeWithoutResult(s->{
                UUID hiddenId=f.write(hidden,f.peer,"unique hidden fixture",NOW.plusNanos(20_000));
                f.hidden.hide(hidden,hiddenId,f.viewer,NOW.plusNanos(30_000));
                f.write(pre,f.peer,"unique prejoin fixture",NOW.plusNanos(5_000));
            });
            assertThat(f.search(f.viewer,"unique",null,20).items()).isEmpty();
            var rows=f.search(f.viewer,"alpha",null,20).items();
            assertThat(rows).extracting(ConversationView::id).containsExactly(pre,hidden);
            assertThat(rows).allSatisfy(v->{assertThat(v.lastMessage()).isNull();assertThat(v.unreadCount()).isZero();});
            assertThat(rows.getFirst().lastMessageAt()).isEqualTo(NOW.plusNanos(10_000));
            assertThat(rows.getLast().lastMessageAt()).isNull();
        }
    }

    @Test void boundedEmptyPageContinuesWithoutInventingResultsAndRejectsInvalidQuery(){
        try(var f=new Fixture()){
            UUID tail=f.group(1,"Rare tail",f.peer,true,false,NOW);
            for(int i=2;i<=55;i++)f.group(i,"Ordinary fixture "+i,f.peer,true,false,NOW);
            f.direct(100,f.named,true);
            var first=f.search(f.viewer,"rare",null,1);
            assertThat(first.items()).isEmpty();assertThat(first.nextCursor()).isNotBlank();
            assertThat(first.totalCount()).isNull();
            var last=f.search(f.viewer,"rare",first.nextCursor(),1);
            assertThat(last.items()).extracting(ConversationView::id).containsExactly(tail);
            assertThat(last.nextCursor()).isNull();
            assertThatThrownBy(()->f.search(f.viewer," ",null,1)).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
            assertThatThrownBy(()->f.search(f.viewer,"a".repeat(201),null,1)).isInstanceOfSatisfying(
                    NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
        }
    }

    @Test void acceptedIncomingConversationReturnsCurrentNamesAndFormerMemberDoesNotMatch(){
        try(var f=new Fixture()){
            UUID accepted=f.direct(1,f.named,true);
            f.jdbc.update("UPDATE messaging_request SET state='ACCEPTED',decided_at=? WHERE conversation_id=?",
                    java.sql.Timestamp.from(NOW),accepted);
            UUID former=f.group(2,"Ordinary group",f.named,true,false,NOW);
            f.jdbc.update("UPDATE messaging_participant SET left_at=? WHERE conversation_id=? AND user_id=?",
                    java.sql.Timestamp.from(NOW.plusSeconds(1)),former,f.named);
            var rows=f.search(f.viewer,"alpha",null,20).items();
            assertThat(rows).extracting(ConversationView::id).containsExactly(accepted);
            assertThat(rows.getFirst().request().incoming()).isTrue();
            assertThat(rows.getFirst().request().state()).isEqualTo("ACCEPTED");
        }
    }

    @Test void unresolvedParticipantIdAndNonMatchingBodyNeverBecomeSearchTerms(){
        try(var f=new Fixture()){
            UUID group=f.group(1,"Ordinary group",f.outsider,true,false,NOW);
            f.tx.executeWithoutResult(s->f.write(group,f.outsider,"visible message fixture",NOW.plusNanos(1000)));
            assertThat(f.search(f.viewer,f.outsider.toString(),null,20).items()).isEmpty();
            assertThat(f.search(f.viewer,"visible message",null,20).items()).isEmpty();
            assertThat(f.search(f.viewer,"ordinary group",null,20).items()).extracting(ConversationView::id).containsExactly(group);
        }
    }

    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID viewer=UUID.randomUUID(),peer=UUID.randomUUID(),named=UUID.randomUUID(),outsider=UUID.randomUUID();
        final long prefix=UUID.randomUUID().getMostSignificantBits();
        final List<UUID> ids=new ArrayList<>();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final EntityManager em;
        final TransactionTemplate tx,read;
        final ConversationRepository conversations;
        final HiddenMessageStore hidden;
        final ConversationService service;
        final RateLimiter rate=mock(RateLimiter.class);

        Fixture(){
            var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);
            var cfg=new Configuration().addAnnotatedClass(MessageEntity.class).addAnnotatedClass(ConversationEntity.class)
                    .addAnnotatedClass(ParticipantEntity.class).addAnnotatedClass(MessageRequestEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource",ds);
            cfg.setProperty("hibernate.hbm2ddl.auto","validate");
            emf=cfg.buildSessionFactory();
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();
            tx=new TransactionTemplate(manager);read=new TransactionTemplate(manager);read.setReadOnly(true);
            em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            conversations=factory.getRepository(ConversationRepository.class);
            var participants=factory.getRepository(ParticipantRepository.class);
            var messages=factory.getRepository(MessageRepository.class);var requests=factory.getRepository(MessageRequestRepository.class);
            hidden=new HiddenMessageStore(jdbc);var privacy=mock(PrivacyDecisionService.class);var graph=mock(SocialGraph.class);
            var accounts=mock(AccountDirectory.class);
            Map<UUID,AccountDirectory.Account> known=Map.of(viewer,account(viewer,"viewer-only","Viewer only"),
                    peer,account(peer,"ordinary-peer","Ordinary person"),named,account(named,"alpha-peer","Alpha person"));
            when(accounts.findAllById(any())).thenAnswer(call->{
                Collection<UUID> requested=call.getArgument(0);
                return requested.stream().map(known::get).filter(Objects::nonNull).toList();
            });
            var projector=new ConversationProjector(conversations,participants,messages,requests,mock(ReceiptStore.class),
                    accounts,mock(MediaAccess.class),mock(ViewerReactions.class),privacy,mock(MessageAttachmentStore.class),graph,hidden);
            service=new ConversationService(conversations,participants,messages,requests,
                    new ConversationMembership(conversations,participants),projector,privacy,graph,accounts,rate,
                    mock(DomainEventPublisher.class),Clock.fixed(NOW.plusSeconds(1),ZoneOffset.UTC),PropertiesFixture.defaults());
        }
        AccountDirectory.Account account(UUID id,String handle,String name){
            var account=mock(AccountDirectory.Account.class);
            when(account.userId()).thenReturn(id);when(account.handle()).thenReturn(handle);when(account.displayName()).thenReturn(name);
            return account;
        }
        UUID group(long sequence,String title,UUID other,boolean own,boolean left,Instant joined){
            UUID id=new UUID(prefix,sequence);ids.add(id);
            tx.executeWithoutResult(s->{
                em.persist(ConversationEntity.group(id,title,other,NOW));em.flush();
                em.persist(ParticipantEntity.member(id,other,NOW));
                if(own){var member=ParticipantEntity.member(id,viewer,joined);if(left)member.leave(NOW.plusSeconds(1));em.persist(member);}
            });
            return id;
        }
        UUID direct(long sequence,UUID other,boolean pending){
            UUID id=new UUID(prefix,sequence);ids.add(id);
            tx.executeWithoutResult(s->{
                em.persist(ConversationEntity.direct(id,other,viewer,other,NOW));em.flush();
                em.persist(ParticipantEntity.member(id,viewer,NOW));em.persist(ParticipantEntity.member(id,other,NOW));
                if(pending)em.persist(MessageRequestEntity.pending(UUID.randomUUID(),id,other,viewer,NOW));
            });
            return id;
        }
        UUID write(UUID id,UUID sender,String body,Instant at){
            UUID message=UUID.randomUUID();
            em.persist(MessageEntity.of(message,id,sender,MessageEntity.Kind.TEXT,body,null,null,null,null,at));
            conversations.findById(id).orElseThrow().recordMessage(message,at);
            return message;
        }
        Page<ConversationView> search(UUID viewer,String q,String cursor,int limit){
            return read.execute(s->service.searchInbox(principal(viewer),q,cursor,limit));
        }
        @Override public void close(){
            for(UUID id:ids){
                jdbc.update("DELETE FROM messaging_request WHERE conversation_id=?",id);
                jdbc.update("DELETE FROM messaging_message_hidden WHERE conversation_id=?",id);
                jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",id);
                jdbc.update("DELETE FROM messaging_conversation WHERE id=?",id);
            }
            emf.close();
        }
    }
}
