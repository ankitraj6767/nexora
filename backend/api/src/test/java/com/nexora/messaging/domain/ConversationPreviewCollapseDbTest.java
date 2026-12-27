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
import com.nexora.privacy.api.PrivacySettings;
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

/** Synthetic one-way blocked sender group preview projection vs current history behavior. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class ConversationPreviewCollapseDbTest {
    private static final Instant NOW=Instant.parse("2026-12-26T10:00:00.123456Z");

    @Test void currentGroupBlockerPreviewShouldMatchExistingOneWayHistoryCollapse(){
        try(var f=new Fixture()){
            UUID group=f.group(1,"Fixture group",f.peer,true,false,NOW);
            UUID message=f.tx.execute(s->f.write(group,f.peer,"Synthetic current group message",NOW.plusNanos(1_000)));
            f.block();
            var history=f.read.execute(s->f.projector.projectMessages(principal(f.viewer),group,
                    List.of(f.messages.findInConversation(group,message).orElseThrow()),Set.of())).getFirst();
            assertThat(history.fromBlockedAccount()).isTrue();
            assertThat(history.body()).isEqualTo("Synthetic current group message");
            var detail=f.read.execute(s->f.service.get(principal(f.viewer),group)).lastMessage();
            var inbox=f.read.execute(s->f.service.inboxPage(principal(f.viewer),null,20)).items().getFirst().lastMessage();
            var search=f.search(f.viewer,"fixture group",null,20).items().getFirst().lastMessage();
            for(var preview:List.of(detail,inbox,search)){
                assertThat(preview.id()).isEqualTo(message);
                assertThat(preview.fromBlockedAccount()).isTrue();
                assertThat(preview.body()).isNull();
            }
        }
    }

    @Test void reverseViewerAndOrdinaryGroupPreviewRemainNormal(){
        try(var f=new Fixture()){
            UUID group=f.group(1,"Fixture group",f.peer,true,false,NOW);
            UUID message=f.tx.execute(s->f.write(group,f.viewer,"Synthetic reverse group message",NOW.plusNanos(1_000)));
            f.block();
            var reverse=f.read.execute(s->f.service.get(principal(f.peer),group)).lastMessage();
            assertThat(reverse.id()).isEqualTo(message);assertThat(reverse.fromBlockedAccount()).isFalse();
            assertThat(reverse.body()).isEqualTo("Synthetic reverse group message");
            var own=f.read.execute(s->f.service.get(principal(f.viewer),group)).lastMessage();
            assertThat(own.fromBlockedAccount()).isFalse();
        }
    }

    @Test void directHistoryAndPreviewRemainReadOnlyNotGroupCollapsed(){
        try(var f=new Fixture()){
            UUID direct=f.direct(1,f.peer,false);
            UUID message=f.tx.execute(s->f.write(direct,f.peer,"Synthetic direct message",NOW.plusNanos(1_000)));
            f.block();
            var row=f.read.execute(s->f.service.get(principal(f.viewer),direct));
            assertThat(row.readOnly()).isTrue();assertThat(row.lastMessage().fromBlockedAccount()).isFalse();
            assertThat(row.lastMessage().body()).isEqualTo("Synthetic direct message");
            var history=f.read.execute(s->f.projector.projectMessages(principal(f.viewer),direct,
                    List.of(f.messages.findInConversation(direct,message).orElseThrow()),Set.of())).getFirst();
            assertThat(history.fromBlockedAccount()).isFalse();
        }
    }

    @Test void blockedGroupTombstoneKeepsItsExistingDeletedReceipt(){
        try(var f=new Fixture()){
            UUID group=f.group(1,"Fixture group",f.peer,true,false,NOW);
            UUID message=f.tx.execute(s->f.write(group,f.peer,"Synthetic original",NOW.plusNanos(1_000)));
            f.tx.executeWithoutResult(s->f.messages.findInConversation(group,message).orElseThrow()
                    .deleteForEveryone(NOW.plusNanos(2_000)));
            f.block();
            var preview=f.read.execute(s->f.service.get(principal(f.viewer),group)).lastMessage();
            assertThat(preview.id()).isEqualTo(message);assertThat(preview.deletedForEveryone()).isTrue();
            assertThat(preview.fromBlockedAccount()).isFalse();assertThat(preview.body()).isNull();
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
        final MessageRepository messages;
        final ConversationProjector projector;
        final SocialGraph graph=mock(SocialGraph.class);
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
            messages=factory.getRepository(MessageRepository.class);var requests=factory.getRepository(MessageRequestRepository.class);
            hidden=new HiddenMessageStore(jdbc);var privacy=mock(PrivacyDecisionService.class);
            when(privacy.settingsOf(any(UUID.class))).thenReturn(mock(PrivacySettings.class));
            var accounts=mock(AccountDirectory.class);
            Map<UUID,AccountDirectory.Account> known=Map.of(viewer,account(viewer,"viewer-only","Viewer only"),
                    peer,account(peer,"ordinary-peer","Ordinary person"),named,account(named,"alpha-peer","Alpha person"));
            when(accounts.findAllById(any())).thenAnswer(call->{
                Collection<UUID> requested=call.getArgument(0);
                return requested.stream().map(known::get).filter(Objects::nonNull).toList();
            });
            projector=new ConversationProjector(conversations,participants,messages,requests,mock(ReceiptStore.class),
                    accounts,mock(MediaAccess.class),mock(ViewerReactions.class),privacy,mock(MessageAttachmentStore.class),graph,hidden);
            service=new ConversationService(conversations,participants,messages,requests,
                    new ConversationMembership(conversations,participants),projector,privacy,graph,accounts,rate,
                    mock(DomainEventPublisher.class),Clock.fixed(NOW.plusSeconds(1),ZoneOffset.UTC),PropertiesFixture.defaults());
        }
        void block(){
            when(graph.blockedByAmong(any(UUID.class),anyCollection())).thenAnswer(call->{
                UUID actor=call.getArgument(0);Collection<UUID> candidates=call.getArgument(1);
                return actor.equals(viewer)&&candidates.contains(peer)?Set.of(peer):Set.of();
            });
            when(graph.blockedAmong(any(UUID.class),anyCollection())).thenAnswer(call->{
                UUID actor=call.getArgument(0);Collection<UUID> candidates=call.getArgument(1);
                if(actor.equals(viewer)&&candidates.contains(peer))return Set.of(peer);
                if(actor.equals(peer)&&candidates.contains(viewer))return Set.of(viewer);
                return Set.of();
            });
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
