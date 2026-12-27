package com.nexora.messaging.domain;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.infrastructure.*;
import com.nexora.messaging.api.MessageView;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.*;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.socialgraph.api.SocialGraph;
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
import java.time.*;
import java.util.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class ReceiptBlockPrivacyDbTest {
 private static final Instant JOIN=Instant.parse("2026-12-27T12:00:00Z");
 @Test void ordinaryGroupCurrentReadersAndRestrictionPreserved(){
  try(var f=new Fixture(false)){f.record(f.reader,f.atJoin);f.record(f.bystander,f.atJoin);
   assertThat(f.visible(f.author,f.atJoin)).containsExactlyInAnyOrder(f.reader,f.bystander);
   f.restricted.add(f.reader); assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.bystander);
  }
 }
 @Test void groupBlockEitherDirectionHidesReadByButOtherReadersRemain(){
  try(var f=new Fixture(false)){f.record(f.reader,f.atJoin);f.record(f.bystander,f.atJoin);
   f.blocked.add(f.reader);
   assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.bystander);
   assertThat(f.projected(f.author,f.atJoin).readBy()).containsExactly(f.bystander);
  }
 }
 @Test void directOrdinaryReadByAndBlockedHistoryRemainSeparate(){
  try(var f=new Fixture(true)){f.record(f.reader,f.atJoin);
   assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.reader);
   f.blocked.add(f.reader);
   assertThat(f.visible(f.author,f.atJoin)).isEmpty();
   var historical=f.projected(f.author,f.atJoin);
   assertThat(historical.readBy()).isEmpty();assertThat(historical.body()).isEqualTo("At join fixture");
  }
 }
 @Test void reverseBlockedViewerCannotObserveBlockersReadState(){
  try(var f=new Fixture(false)){f.record(f.author,f.reverseMsg);f.record(f.bystander,f.reverseMsg);
   f.blocked.add(f.author);
   assertThat(f.visible(f.reader,f.reverseMsg)).containsExactly(f.bystander);
  }
 }
 @Test void ownMarkerAdvancesWithoutSharedReceiptWhenDirectPairBlocked(){
  try(var f=new Fixture(true)){
   f.blocked.add(f.author);
   int written=f.tx.<Integer>execute(s->f.service.markRead(principal(f.reader),f.conversation,f.through));
   assertThat(written).isZero();
   assertThat(f.receipts.readersOf(f.conversation,List.of(f.atJoin,f.through))).isEmpty();
   assertThat(f.jdbc.queryForObject("SELECT last_read_message_id FROM messaging_participant WHERE conversation_id=? AND user_id=?",UUID.class,f.conversation,f.reader)).isEqualTo(f.through);
  }
 }
 @Test void ordinaryReceiptOptOutChangesOnlySharedStateNotOwnMarker(){
  try(var f=new Fixture(false)){
   f.off.add(f.reader);
   int written=f.tx.<Integer>execute(s->f.service.markRead(principal(f.reader),f.conversation,f.through));
   assertThat(written).isZero();
   assertThat(f.receipts.readersOf(f.conversation,List.of(f.atJoin,f.through))).isEmpty();
   assertThat(f.jdbc.queryForObject("SELECT last_read_message_id FROM messaging_participant WHERE conversation_id=? AND user_id=?",UUID.class,f.conversation,f.reader)).isEqualTo(f.through);
  }
 }
 @Test void legitimateHistoricalReceiptAfterMemberLeavesRemainsVisibleToCurrentPeer(){
  try(var f=new Fixture(false)){f.record(f.reader,f.atJoin);
   f.tx.executeWithoutResult(s->f.participants.findActive(f.conversation,f.reader).orElseThrow().leave(JOIN.plusSeconds(8)));
   assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.reader);
   assertThatThrownBy(()->f.tx.execute(s->f.service.markRead(principal(f.reader),f.conversation,f.through)))
     .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.CONVERSATION_NOT_FOUND));
  }
 }
 @Test void ordinaryDirectReaderSharesAndPrivateMarkerAdvances() {
  try(var f=new Fixture(true)){
   int written=f.tx.<Integer>execute(s->f.service.markRead(principal(f.reader),f.conversation,f.through));
   assertThat(written).isPositive();
   assertThat(f.visible(f.author,f.through)).containsExactly(f.reader);
   assertThat(f.jdbc.queryForObject("SELECT last_read_message_id FROM messaging_participant WHERE conversation_id=? AND user_id=?",UUID.class,f.conversation,f.reader)).isEqualTo(f.through);
  }
 }
 @Test void currentViewerReceiptOptOutWithholdsOthersEvenWhenNoBlock() {
  try(var f=new Fixture(false)){f.record(f.reader,f.atJoin);f.record(f.bystander,f.atJoin);
   f.off.add(f.author);assertThat(f.visible(f.author,f.atJoin)).isEmpty();
   f.off.remove(f.author);assertThat(f.visible(f.author,f.atJoin)).containsExactlyInAnyOrder(f.reader,f.bystander);
  }
 }
 @Test void messageProjectionEntrypointsUsePrimaryTransaction() {
  Set<String> required=Set.of("search","history","historyPage","one");
  var methods=Arrays.stream(MessageService.class.getMethods()).filter(m->required.contains(m.getName())).toList();
  assertThat(methods).extracting(java.lang.reflect.Method::getName).containsExactlyInAnyOrderElementsOf(required);
  assertThat(methods).allSatisfy(m->{
   var annotation=m.getAnnotation(org.springframework.transaction.annotation.Transactional.class);
   assertThat(annotation).isNotNull();assertThat(annotation.readOnly()).isFalse();
  });
 }
 private static NexoraPrincipal principal(UUID id){return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");}
 private static final class Fixture implements AutoCloseable {
  final UUID conversation=UUID.randomUUID(),author=UUID.randomUUID(),reader=UUID.randomUUID(),bystander=UUID.randomUUID();
  final UUID prejoin=UUID.randomUUID(),atJoin=UUID.randomUUID(),hiddenId=UUID.randomUUID(),through=UUID.randomUUID(),reverseMsg=UUID.randomUUID();
  final JdbcTemplate jdbc;final EntityManagerFactory emf;final TransactionTemplate tx;
  final ConversationProjector projector;final ReceiptService service;final ReceiptStore receipts;final ParticipantRepository participants;final HiddenMessageStore hidden;final MessageRepository messages;
  final Set<UUID> blocked=new HashSet<>(),restricted=new HashSet<>(),off=new HashSet<>();
  PrivacySettings settings(UUID id){var defaults=PrivacySettings.defaults(id,false);var values=new EnumMap<PrivacySetting,Object>(PrivacySetting.class);values.putAll(defaults.values());values.put(PrivacySetting.READ_RECEIPTS,!off.contains(id));return new PrivacySettings(id,values,Set.of(),false);}
  Fixture(boolean direct){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);receipts=new ReceiptStore(jdbc);hidden=new HiddenMessageStore(jdbc);
   var cfg=new Configuration().addAnnotatedClass(MessageEntity.class).addAnnotatedClass(ConversationEntity.class).addAnnotatedClass(ParticipantEntity.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
   emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   var em=SharedEntityManagerCreator.createSharedEntityManager(emf);var factory=new JpaRepositoryFactory(em);
   var conversations=factory.getRepository(ConversationRepository.class);participants=factory.getRepository(ParticipantRepository.class);messages=factory.getRepository(MessageRepository.class);
   var graph=mock(SocialGraph.class);
   when(graph.blockedEitherWay(any(),any())).thenAnswer(c->blocked.contains(c.getArgument(0))||blocked.contains(c.getArgument(1)));
   when(graph.blockedAmong(any(),anyCollection())).thenAnswer(c->{UUID id=c.getArgument(0);Collection<UUID> candidates=c.getArgument(1);return candidates.stream().filter(x->blocked.contains(id)||blocked.contains(x)).collect(java.util.stream.Collectors.toSet());});
   when(graph.restrictingAmong(any(),anyCollection())).thenAnswer(c->{Collection<UUID> ids=c.getArgument(1);return ids.stream().filter(restricted::contains).collect(java.util.stream.Collectors.toSet());});
   var privacy=mock(PrivacyDecisionService.class);
   when(privacy.settingsOf(any(UUID.class))).thenAnswer(c->settings(c.getArgument(0)));
   when(privacy.settingsOf(anyCollection())).thenAnswer(c->{Collection<UUID> ids=c.getArgument(0);Map<UUID,PrivacySettings> result=new HashMap<>();for(UUID id:ids)result.put(id,settings(id));return result;});
   var membership=new ConversationMembership(conversations,participants);
   projector=new ConversationProjector(conversations,participants,messages,mock(MessageRequestRepository.class),receipts,mock(AccountDirectory.class),mock(MediaAccess.class),mock(ViewerReactions.class),privacy,mock(MessageAttachmentStore.class),graph,hidden);
   service=new ReceiptService(receipts,participants,messages,membership,privacy,Clock.fixed(JOIN.plusSeconds(10),ZoneOffset.UTC),graph,mock(DomainEventPublisher.class),hidden);
   tx.executeWithoutResult(s->{
    em.persist(direct?ConversationEntity.direct(conversation,author,reader,author,JOIN.minusSeconds(5)):ConversationEntity.group(conversation,"Synthetic fixture",author,JOIN.minusSeconds(5)));em.flush();
    em.persist(ParticipantEntity.member(conversation,author,JOIN.minusSeconds(5)));
    em.persist(ParticipantEntity.member(conversation,reader,JOIN));
    if(!direct)em.persist(ParticipantEntity.member(conversation,bystander,JOIN.minusSeconds(5)));
    em.persist(MessageEntity.of(prejoin,conversation,author,MessageEntity.Kind.TEXT,"Prejoin fixture",null,null,null,null,JOIN.minusSeconds(1)));
    em.persist(MessageEntity.of(atJoin,conversation,author,MessageEntity.Kind.TEXT,"At join fixture",null,null,null,null,JOIN));
    em.persist(MessageEntity.of(hiddenId,conversation,author,MessageEntity.Kind.TEXT,"Hidden fixture",null,null,null,null,JOIN.plusSeconds(1)));
    em.persist(MessageEntity.of(through,conversation,author,MessageEntity.Kind.TEXT,"Through fixture",null,null,null,null,JOIN.plusSeconds(2)));
    em.persist(MessageEntity.of(reverseMsg,conversation,reader,MessageEntity.Kind.TEXT,"Reverse fixture",null,null,null,null,JOIN.plusSeconds(3)));
   });
  }
  void record(UUID id,UUID message){tx.execute(s->receipts.record(conversation,message,id,ReceiptStore.read(),JOIN.plusSeconds(3)));}
  Set<UUID> visible(UUID viewer,UUID id){return tx.execute(s->projector.visibleReaders(viewer,conversation,List.of(id)).getOrDefault(id,Set.of()));}
  MessageView projected(UUID viewer,UUID id){return tx.execute(s->projector.projectMessages(principal(viewer),conversation,List.of(messages.findInConversation(conversation,id).orElseThrow()),Set.of()).getFirst());}
  public void close(){emf.close();jdbc.update("DELETE FROM messaging_receipt WHERE conversation_id=?",conversation);jdbc.update("DELETE FROM messaging_message_hidden WHERE conversation_id=?",conversation);jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",conversation);jdbc.update("DELETE FROM messaging_conversation WHERE id=?",conversation);}
 }
}
