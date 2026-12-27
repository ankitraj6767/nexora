package com.nexora.messaging.domain;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.messaging.infrastructure.*;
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
class ReceiptRealtimePrivacyDbTest {
 private static final Instant JOIN=Instant.parse("2026-12-27T12:00:00Z");
 @Test void ordinaryGroupAndDirectCurrentExactReadAreAllowed() {
  for(boolean direct:List.of(false,true))try(var f=new Fixture(direct)){
   f.read();
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isTrue();
   if(!direct)assertThat(f.allowed(f.bystander,f.reader,f.atJoin)).isTrue();
   assertThat(f.allowed(f.reader,f.reader,f.atJoin)).isFalse();
  }
 }
 @Test void bothCurrentSettingsAndIndependentOtherViewerAreEnforced() {
  try(var f=new Fixture(false)){
   f.read();f.off.add(f.author);
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
   assertThat(f.allowed(f.bystander,f.reader,f.atJoin)).isTrue();
   f.off.clear();f.off.add(f.reader);
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
   assertThat(f.allowed(f.bystander,f.reader,f.atJoin)).isFalse();
   f.off.clear();assertThat(f.allowed(f.author,f.reader,f.atJoin)).isTrue();
  }
 }
 @Test void currentBidirectionalBlockAndRestrictionWithholdWithoutAffectingOtherViewer() {
  try(var f=new Fixture(false)){
   f.read();f.blocked.add(f.author);
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
   assertThat(f.allowed(f.bystander,f.reader,f.atJoin)).isTrue();
   f.blocked.clear();f.blocked.add(f.reader);
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
   f.blocked.clear();f.restricted.add(f.reader);
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
  }
 }
 @Test void departedReaderRetainsHistoricalReadButQueuedLiveSignalIsWithheld() {
  try(var f=new Fixture(false)){
   f.read();f.leave(f.reader);
   assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.reader);
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
  }
 }
 @Test void departedAndRejoinedViewerCannotReceiveOldMessageSignal() {
  try(var f=new Fixture(false)){
   f.read();f.leave(f.author);
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
   assertThat(f.allowed(f.bystander,f.reader,f.atJoin)).isTrue();
   f.rejoin(f.author,f.reader);
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
  }
 }
 @Test void rejoinedReaderCannotShareOldUnprovenReceipt() {
  try(var f=new Fixture(false)){
   f.read();f.leave(f.reader);f.rejoin(f.reader,f.author);
   assertThat(f.rawReceiptIds()).containsExactly(f.atJoin);
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
  }
 }
 @Test void viewerHiddenWithholdsButReaderPrivateHideAfterReadDoesNotLeak() {
  try(var f=new Fixture(false)){
   f.read();f.hidden.hide(f.conversation,f.atJoin,f.reader,JOIN.plusSeconds(8));
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isTrue();
   f.hidden.hide(f.conversation,f.atJoin,f.author,JOIN.plusSeconds(9));
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
   assertThat(f.allowed(f.bystander,f.reader,f.atJoin)).isTrue();
  }
 }
 @Test void exactDurableReadAndCurrentMessageRequiredNotDeliveryOrTombstone() {
  try(var f=new Fixture(false)){
   f.tx.executeWithoutResult(t->f.service.markDelivered(principal(f.reader),f.conversation,f.atJoin));
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
   f.read();assertThat(f.allowed(f.author,f.reader,f.atJoin)).isTrue();
   // A reader's own message is never a shared read receipt, even if an inconsistent legacy row exists.
   f.tx.execute(t->f.receipts.record(f.conversation,f.reverseMsg,f.reader,ReceiptStore.read(),JOIN.plusSeconds(4)));
   assertThat(f.allowed(f.author,f.reader,f.reverseMsg)).isFalse();
   assertThat(f.allowed(f.author,f.reader,UUID.randomUUID())).isFalse();
   assertThat(f.allowed(UUID.randomUUID(),f.reader,f.atJoin)).isFalse();
   assertThat(f.allowed(f.author,UUID.randomUUID(),f.atJoin)).isFalse();
   assertThat(f.tx.<Boolean>execute(t->f.service.canSeeRealtimeReceipt(principal(f.author),UUID.randomUUID(),f.atJoin,f.reader))).isFalse();
   f.tx.executeWithoutResult(t->f.messages.findInConversation(f.conversation,f.atJoin).orElseThrow().deleteForEveryone(JOIN.plusSeconds(10)));
   assertThat(f.allowed(f.author,f.reader,f.atJoin)).isFalse();
  }
 }
 @Test void realtimeGateUsesPrimaryTransaction() throws Exception {
  var method=ReceiptService.class.getMethod("canSeeRealtimeReceipt",NexoraPrincipal.class,UUID.class,UUID.class,UUID.class);
  assertThat(method.getAnnotation(org.springframework.transaction.annotation.Transactional.class)).isNotNull();
  assertThat(method.getAnnotation(org.springframework.transaction.annotation.Transactional.class).readOnly()).isFalse();
 }
 private static NexoraPrincipal principal(UUID id){return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");}
 private static final class Fixture implements AutoCloseable {
  final UUID conversation=UUID.randomUUID(),author=UUID.randomUUID(),reader=UUID.randomUUID(),bystander=UUID.randomUUID();
  final UUID prejoin=UUID.randomUUID(),atJoin=UUID.randomUUID(),hiddenId=UUID.randomUUID(),through=UUID.randomUUID(),reverseMsg=UUID.randomUUID();
  final JdbcTemplate jdbc;final EntityManagerFactory emf;final TransactionTemplate tx;
  final ConversationProjector projector;final ReceiptService service;final MessageRepository messages;final ConversationMembership membership;final ConversationRepository conversations;final DomainEventPublisher events=mock(DomainEventPublisher.class);final ReceiptStore receipts;final ParticipantRepository participants;final HiddenMessageStore hidden;
  final Set<UUID> blocked=new HashSet<>(),restricted=new HashSet<>(),off=new HashSet<>();
  PrivacySettings settings(UUID id){var defaults=PrivacySettings.defaults(id,false);var values=new EnumMap<PrivacySetting,Object>(PrivacySetting.class);values.putAll(defaults.values());values.put(PrivacySetting.READ_RECEIPTS,!off.contains(id));return new PrivacySettings(id,values,Set.of(),false);}
  Fixture(boolean direct){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);receipts=new ReceiptStore(jdbc);hidden=new HiddenMessageStore(jdbc);
   var cfg=new Configuration().addAnnotatedClass(MessageEntity.class).addAnnotatedClass(ConversationEntity.class).addAnnotatedClass(ParticipantEntity.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
   emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   var em=SharedEntityManagerCreator.createSharedEntityManager(emf);var factory=new JpaRepositoryFactory(em);
   conversations=factory.getRepository(ConversationRepository.class);participants=factory.getRepository(ParticipantRepository.class);messages=factory.getRepository(MessageRepository.class);
   var graph=mock(SocialGraph.class);
   when(graph.blockedEitherWay(any(),any())).thenAnswer(c->blocked.contains(c.getArgument(0))||blocked.contains(c.getArgument(1)));
   when(graph.blockedAmong(any(),anyCollection())).thenAnswer(c->{UUID id=c.getArgument(0);Collection<UUID> candidates=c.getArgument(1);return candidates.stream().filter(x->blocked.contains(id)||blocked.contains(x)).collect(java.util.stream.Collectors.toSet());});
   when(graph.restricts(any(),any())).thenAnswer(c->restricted.contains(c.getArgument(0)));
   when(graph.restrictingAmong(any(),anyCollection())).thenAnswer(c->{Collection<UUID> ids=c.getArgument(1);return ids.stream().filter(restricted::contains).collect(java.util.stream.Collectors.toSet());});
   var privacy=mock(PrivacyDecisionService.class);
   when(privacy.settingsOf(any(UUID.class))).thenAnswer(c->settings(c.getArgument(0)));
   when(privacy.settingsOf(anyCollection())).thenAnswer(c->{Collection<UUID> ids=c.getArgument(0);Map<UUID,PrivacySettings> result=new HashMap<>();for(UUID id:ids)result.put(id,settings(id));return result;});
   membership=new ConversationMembership(conversations,participants);
   projector=new ConversationProjector(conversations,participants,messages,mock(MessageRequestRepository.class),receipts,mock(AccountDirectory.class),mock(MediaAccess.class),mock(ViewerReactions.class),privacy,mock(MessageAttachmentStore.class),graph,hidden);
   service=new ReceiptService(receipts,participants,messages,membership,privacy,Clock.fixed(JOIN.plusSeconds(10),ZoneOffset.UTC),graph,events,hidden);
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
  List<UUID> rawReceiptIds(){return jdbc.queryForList("SELECT message_id FROM messaging_receipt WHERE conversation_id=? AND user_id=?",UUID.class,conversation,reader);}
  void read(){assertThat(tx.<Integer>execute(t->service.markRead(principal(reader),conversation,atJoin))).isOne();}
  boolean allowed(UUID viewer,UUID readerId,UUID message){return tx.<Boolean>execute(t->service.canSeeRealtimeReceipt(principal(viewer),conversation,message,readerId));}
  void leave(UUID id){tx.executeWithoutResult(t->membership.requireWithConversationForUpdate(principal(id),conversation).participant().leave(JOIN.plusSeconds(5)));}
  void rejoin(UUID id,UUID active){tx.executeWithoutResult(t->{conversations.lockMemberConversation(conversation,active);participants.findIncludingLeft(conversation,id).orElseThrow().rejoin(JOIN.plusSeconds(6));});}
  public void close(){emf.close();jdbc.update("DELETE FROM messaging_receipt WHERE conversation_id=?",conversation);jdbc.update("DELETE FROM messaging_message_hidden WHERE conversation_id=?",conversation);jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",conversation);jdbc.update("DELETE FROM messaging_conversation WHERE id=?",conversation);}
 }
}
