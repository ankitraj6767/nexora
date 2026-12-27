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
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named=ThrowawayPostgres.URL_ENV,matches=".+")
class ReceiptMembershipPrivacyDbTest {
 private static final Instant JOIN=Instant.parse("2026-12-27T12:00:00Z");
 @Test void markReadThroughOnlyCurrentVisibleMessagesAndExactJoinBoundary(){
  try(var f=new Fixture(false)){
   f.hidden.hide(f.conversation,f.hiddenId,f.reader,JOIN.plusSeconds(1));
   int written=f.tx.<Integer>execute(t->f.service.markRead(principal(f.reader),f.conversation,f.through));
   assertThat(written).isEqualTo(2);
   assertThat(f.rawReceiptIds()).containsExactlyInAnyOrder(f.atJoin,f.through);
   assertThat(f.visible(f.author,f.prejoin)).isEmpty();
   assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.reader);
   assertThat(f.marker()).isEqualTo(f.through);
   verify(f.events,times(1)).publish(any());
  }
 }
 @Test void inaccessibleThroughDoesNotMovePrivateMarkerOrWriteReceiptOrEvent(){
  try(var f=new Fixture(false)){
   f.hidden.hide(f.conversation,f.hiddenId,f.reader,JOIN.plusSeconds(1));
   for(UUID id:List.of(f.prejoin,f.hiddenId,UUID.randomUUID())){
    assertThatThrownBy(()->f.tx.execute(t->f.service.markRead(principal(f.reader),f.conversation,id)))
      .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.MESSAGE_NOT_FOUND));
   }
   assertThat(f.marker()).isNull();assertThat(f.rawReceiptIds()).isEmpty();verifyNoInteractions(f.events);
  }
 }
 @Test void deliveryRequiresSameCurrentVisibleMembershipAndFirstValidAckOnly(){
  try(var f=new Fixture(false)){
   f.hidden.hide(f.conversation,f.hiddenId,f.reader,JOIN.plusSeconds(1));
   for(UUID id:List.of(f.prejoin,f.hiddenId)){
    assertThatThrownBy(()->f.tx.executeWithoutResult(t->f.service.markDelivered(principal(f.reader),f.conversation,id)))
      .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.MESSAGE_NOT_FOUND));
   }
   assertThat(f.rawReceiptIds()).isEmpty();verifyNoInteractions(f.events);
   f.tx.executeWithoutResult(t->f.service.markDelivered(principal(f.reader),f.conversation,f.atJoin));
   f.tx.executeWithoutResult(t->f.service.markDelivered(principal(f.reader),f.conversation,f.atJoin));
   assertThat(f.rawReceiptIds()).containsExactly(f.atJoin);
   assertThat(f.jdbc.queryForObject("SELECT state FROM messaging_receipt WHERE conversation_id=? AND message_id=? AND user_id=?",String.class,f.conversation,f.atJoin,f.reader)).isEqualTo("DELIVERED");
   verify(f.events,times(1)).publish(any());
   assertThat(f.marker()).isNull();
  }
 }
 @Test void unprovenLegacyReceiptBeforeJoinIsWithheldWithoutDeletingStorage(){
  try(var f=new Fixture(false)){
   f.record(f.reader,f.prejoin);
   f.record(f.reader,f.atJoin);
   assertThat(f.rawReceiptIds()).containsExactlyInAnyOrder(f.prejoin,f.atJoin);
   assertThat(f.visible(f.author,f.prejoin)).isEmpty();
   assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.reader);
  }
 }
 @Test void retainedFormerReaderIntervalPreservesValidHistoryButExcludesDepartureBoundary(){
  try(var f=new Fixture(false)){
   f.tx.execute(t->f.receipts.record(f.conversation,f.atJoin,f.reader,ReceiptStore.read(),JOIN.plusMillis(500)));
   f.tx.execute(t->f.receipts.record(f.conversation,f.hiddenId,f.reader,ReceiptStore.read(),JOIN.plusSeconds(1)));
   f.tx.executeWithoutResult(t->f.membership.requireWithConversationForUpdate(principal(f.reader),f.conversation).participant().leave(JOIN.plusSeconds(1)));
   assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.reader);
   assertThat(f.visible(f.author,f.hiddenId)).isEmpty();
   assertThat(f.rawReceiptIds()).containsExactlyInAnyOrder(f.atJoin,f.hiddenId);
  }
 }
 @Test void rejoinWithholdsUnprovableOldIntervalButPreservesNewCurrentValidReceipt(){
  try(var f=new Fixture(false)){
   f.tx.execute(t->f.receipts.record(f.conversation,f.atJoin,f.reader,ReceiptStore.read(),JOIN.plusMillis(500)));
   f.tx.executeWithoutResult(t->f.membership.requireWithConversationForUpdate(principal(f.reader),f.conversation).participant().leave(JOIN.plusSeconds(1)));
   f.tx.executeWithoutResult(t->{f.conversations.lockMemberConversation(f.conversation,f.author);f.participants.findIncludingLeft(f.conversation,f.reader).orElseThrow().rejoin(JOIN.plusSeconds(2));});
   assertThat(f.visible(f.author,f.atJoin)).isEmpty();
   assertThat(f.rawReceiptIds()).containsExactly(f.atJoin);
   assertThat(f.tx.<Integer>execute(t->f.service.markRead(principal(f.reader),f.conversation,f.through))).isOne();
   assertThat(f.visible(f.author,f.through)).containsExactly(f.reader);
   assertThat(f.rawReceiptIds()).containsExactlyInAnyOrder(f.atJoin,f.through);
  }
 }
 @Test void hidingAfterAValidReadDoesNotRevealPrivateHideThroughHistoricalReceipt(){
  try(var f=new Fixture(false)){
   f.tx.execute(t->f.service.markRead(principal(f.reader),f.conversation,f.atJoin));
   assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.reader);
   f.hidden.hide(f.conversation,f.atJoin,f.reader,JOIN.plusSeconds(9));
   assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.reader);
  }
 }
 @Test void leaveWinsCurrentMembershipLockAndWaitingReadCannotWrite() throws Exception {
  try(var f=new Fixture(false);var pool=Executors.newFixedThreadPool(2)){
   var locked=new CountDownLatch(1);var release=new CountDownLatch(1);var start=new CountDownLatch(1);var pid=new AtomicInteger();
   Future<?> leave=pool.submit(()->f.tx.executeWithoutResult(t->{var self=f.membership.requireWithConversationForUpdate(principal(f.reader),f.conversation).participant();self.leave(JOIN.plusSeconds(5));locked.countDown();await(release);}));
   assertThat(locked.await(10,TimeUnit.SECONDS)).isTrue();
   Future<Integer> read=pool.submit(()->f.tx.execute(t->{pid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));start.countDown();return f.service.markRead(principal(f.reader),f.conversation,f.through);}));
   try{assertThat(start.await(10,TimeUnit.SECONDS)).isTrue();f.awaitLock(pid.get());}finally{release.countDown();}
   leave.get(10,TimeUnit.SECONDS);
   assertThatThrownBy(()->read.get(10,TimeUnit.SECONDS)).isInstanceOfSatisfying(ExecutionException.class,e->assertThat(e.getCause()).isInstanceOfSatisfying(NexoraException.class,x->assertThat(x.code()).isEqualTo(ErrorCode.CONVERSATION_NOT_FOUND)));
   assertThat(f.rawReceiptIds()).isEmpty();assertThat(f.marker()).isNull();verifyNoInteractions(f.events);
  }
 }
 @Test void validReadWinsBeforeLeaveAndRetainedIntervalStillProvesReceipt() throws Exception {
  try(var f=new Fixture(false);var pool=Executors.newFixedThreadPool(2)){
   var locked=new CountDownLatch(1);var release=new CountDownLatch(1);var start=new CountDownLatch(1);var pid=new AtomicInteger();
   Future<Integer> read=pool.submit(()->f.tx.execute(t->{int n=f.service.markRead(principal(f.reader),f.conversation,f.atJoin);locked.countDown();await(release);return n;}));
   assertThat(locked.await(10,TimeUnit.SECONDS)).isTrue();
   Future<?> leave=pool.submit(()->f.tx.executeWithoutResult(t->{pid.set(f.jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));start.countDown();f.membership.requireWithConversationForUpdate(principal(f.reader),f.conversation).participant().leave(JOIN.plusSeconds(20));}));
   try{assertThat(start.await(10,TimeUnit.SECONDS)).isTrue();f.awaitLock(pid.get());}finally{release.countDown();}
   assertThat(read.get(10,TimeUnit.SECONDS)).isOne();leave.get(10,TimeUnit.SECONDS);
   assertThat(f.visible(f.author,f.atJoin)).containsExactly(f.reader);
   assertThat(f.rawReceiptIds()).containsExactly(f.atJoin);
  }
 }
 private static void await(CountDownLatch gate){try{if(!gate.await(10,TimeUnit.SECONDS))throw new AssertionError("synthetic release timeout");}catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}}
 private static NexoraPrincipal principal(UUID id){return new NexoraPrincipal(id,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of(),null,null,"en","IN");}
 private static final class Fixture implements AutoCloseable {
  final UUID conversation=UUID.randomUUID(),author=UUID.randomUUID(),reader=UUID.randomUUID(),bystander=UUID.randomUUID();
  final UUID prejoin=UUID.randomUUID(),atJoin=UUID.randomUUID(),hiddenId=UUID.randomUUID(),through=UUID.randomUUID(),reverseMsg=UUID.randomUUID();
  final JdbcTemplate jdbc;final EntityManagerFactory emf;final TransactionTemplate tx;
  final ConversationProjector projector;final ReceiptService service;final ConversationMembership membership;final ConversationRepository conversations;final DomainEventPublisher events=mock(DomainEventPublisher.class);final ReceiptStore receipts;final ParticipantRepository participants;final HiddenMessageStore hidden;
  final Set<UUID> blocked=new HashSet<>(),restricted=new HashSet<>(),off=new HashSet<>();
  PrivacySettings settings(UUID id){var defaults=PrivacySettings.defaults(id,false);var values=new EnumMap<PrivacySetting,Object>(PrivacySetting.class);values.putAll(defaults.values());values.put(PrivacySetting.READ_RECEIPTS,!off.contains(id));return new PrivacySettings(id,values,Set.of(),false);}
  Fixture(boolean direct){
   var ds=ThrowawayPostgres.dataSource();jdbc=new JdbcTemplate(ds);receipts=new ReceiptStore(jdbc);hidden=new HiddenMessageStore(jdbc);
   var cfg=new Configuration().addAnnotatedClass(MessageEntity.class).addAnnotatedClass(ConversationEntity.class).addAnnotatedClass(ParticipantEntity.class);
   cfg.getProperties().put("hibernate.connection.datasource",ds);cfg.setProperty("hibernate.hbm2ddl.auto","validate");
   emf=cfg.buildSessionFactory();var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());manager.setDataSource(ds);manager.afterPropertiesSet();tx=new TransactionTemplate(manager);
   var em=SharedEntityManagerCreator.createSharedEntityManager(emf);var factory=new JpaRepositoryFactory(em);
   conversations=factory.getRepository(ConversationRepository.class);participants=factory.getRepository(ParticipantRepository.class);var messages=factory.getRepository(MessageRepository.class);
   var graph=mock(SocialGraph.class);
   when(graph.blockedEitherWay(any(),any())).thenAnswer(c->blocked.contains(c.getArgument(0))||blocked.contains(c.getArgument(1)));
   when(graph.blockedAmong(any(),anyCollection())).thenAnswer(c->{UUID id=c.getArgument(0);Collection<UUID> candidates=c.getArgument(1);return candidates.stream().filter(x->blocked.contains(id)||blocked.contains(x)).collect(java.util.stream.Collectors.toSet());});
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
  UUID marker(){return jdbc.queryForObject("SELECT last_read_message_id FROM messaging_participant WHERE conversation_id=? AND user_id=?",UUID.class,conversation,reader);}
  void awaitLock(int pid) throws Exception {long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(10);while(System.nanoTime()<deadline){if(jdbc.queryForList("SELECT wait_event_type FROM pg_stat_activity WHERE pid=?",String.class,pid).contains("Lock"))return;Thread.sleep(20);}throw new AssertionError("expected actual PostgreSQL lock wait");}
  public void close(){emf.close();jdbc.update("DELETE FROM messaging_receipt WHERE conversation_id=?",conversation);jdbc.update("DELETE FROM messaging_message_hidden WHERE conversation_id=?",conversation);jdbc.update("DELETE FROM messaging_message WHERE conversation_id=?",conversation);jdbc.update("DELETE FROM messaging_conversation WHERE id=?",conversation);}
 }
}
