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

/** Synthetic PostgreSQL exact capped conversation participant projection includes its current caller. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ConversationParticipantCapDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void largeCurrentGroupKeepsCallerWithinExistingCapAcrossDetailInboxAndSearch(){
        try(var f=new Fixture()){
            UUID group=f.group(1,"Large fixture group",f.peer,true,false,NOW);
            List<UUID> added=new ArrayList<>();
            f.tx.executeWithoutResult(s->{
                for(int i=0;i<20;i++){
                    UUID id=UUID.randomUUID();added.add(id);
                    emPersistMember(f,group,id);
                }
                var departed=ParticipantEntity.member(group,f.outsider,NOW);
                departed.leave(NOW.plusSeconds(1));f.em.persist(departed);
            });
            // The repository query has no ORDER BY, so test a valid ordering with caller beyond the cap.
            // Every row still comes from the actual PostgreSQL query; only its unspecified order is normalized.
            List<UUID> expected=f.read.execute(s->f.orderedRows(List.of(group)).stream()
                    .filter(row->!row.getUserId().equals(f.viewer)).limit(15).map(ParticipantEntity::getUserId).toList());
            var detail=f.read.execute(s->f.service.get(principal(f.viewer),group));
            var inbox=f.read.execute(s->f.service.inboxPage(principal(f.viewer),null,20)).items().getFirst();
            var search=f.search(f.viewer,"large fixture",null,20).items().getFirst();
            for(var view:List.of(detail,inbox,search)){
                assertThat(view.participants()).hasSize(16);
                List<UUID> ids=view.participants().stream().map(ConversationView.Participant::userId).toList();
                assertThat(ids).contains(f.viewer).doesNotContain(f.outsider).doesNotHaveDuplicates();
                assertThat(ids.stream().filter(id->!id.equals(f.viewer)).toList()).containsExactlyElementsOf(expected);
                assertThat(view.participants().stream().filter(p->p.userId().equals(f.viewer)).findFirst().orElseThrow().left()).isFalse();
            }
        }
    }

    @Test void ordinaryDirectAndSmallGroupsKeepExistingParticipantOrderAndScope(){
        try(var f=new Fixture()){
            UUID group=f.group(1,"Small fixture",f.peer,true,false,NOW);
            UUID direct=f.direct(2,f.named,false);
            for(UUID id:List.of(group,direct)){
                var expected=f.read.execute(s->f.orderedRows(List.of(id)).stream().map(ParticipantEntity::getUserId).toList());
                var detail=f.read.execute(s->f.service.get(principal(f.viewer),id));
                assertThat(detail.participants()).extracting(ConversationView.Participant::userId).containsExactlyElementsOf(expected);
                assertThat(detail.participants()).allSatisfy(p->assertThat(p.left()).isFalse());
            }
            assertThatThrownBy(()->f.read.execute(s->f.service.get(principal(f.outsider),group)))
                    .isInstanceOf(NexoraException.class);
        }
    }

    private static void emPersistMember(Fixture f,UUID group,UUID actor){
        f.em.persist(ParticipantEntity.member(group,actor,NOW));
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
        final ParticipantRepository realParticipants;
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
            realParticipants=factory.getRepository(ParticipantRepository.class);
            var participants=mock(ParticipantRepository.class,org.mockito.AdditionalAnswers.delegatesTo(realParticipants));
            doAnswer(call->orderedRows(call.getArgument(0))).when(participants).findActiveMembersIn(anyCollection());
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
        List<ParticipantEntity> orderedRows(Collection<UUID> conversationIds){
            return realParticipants.findActiveMembersIn(conversationIds).stream()
                    .sorted(Comparator.comparing((ParticipantEntity row)->row.getUserId().equals(viewer))
                            .thenComparing(ParticipantEntity::getUserId)).toList();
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
