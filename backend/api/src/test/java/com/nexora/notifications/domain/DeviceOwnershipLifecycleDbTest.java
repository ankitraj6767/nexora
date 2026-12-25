package com.nexora.notifications.domain;

import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.api.NotificationPreferenceCheck;
import com.nexora.notifications.infrastructure.*;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.outbound.MailSender;
import com.nexora.platform.outbound.PushGateway;
import com.nexora.platform.outbound.PushSender;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.socialgraph.api.SocialGraph;
import com.nexora.testing.PropertiesFixture;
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

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class DeviceOwnershipLifecycleDbTest {
    @Test
    void accountSwitchRebindsOneInstallAndOnlyCurrentOwnerCanUnregisterOrReceive() throws Exception {
        var ds=ThrowawayPostgres.dataSource();
        var cfg=new Configuration().addAnnotatedClass(DeviceTokenEntity.class)
                .addAnnotatedClass(NotificationEntity.class).addAnnotatedClass(DeliveryEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource",ds);
        cfg.setProperty("hibernate.hbm2ddl.auto","validate");
        UUID a=UUID.randomUUID(),b=UUID.randomUUID(),c=UUID.randomUUID();
        String token="fixture-install-"+UUID.randomUUID(),second="fixture-install-"+UUID.randomUUID();
        Instant now=Instant.parse("2026-12-01T10:00:00Z");var clock=Clock.fixed(now,ZoneOffset.UTC);
        List<UUID> noteIds=new ArrayList<>(),deliveryIds=new ArrayList<>();
        var jdbc=new JdbcTemplate(ds);
        try(EntityManagerFactory emf=cfg.buildSessionFactory()) {
            var manager=new JpaTransactionManager(emf);manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);manager.afterPropertiesSet();
            var tx=new TransactionTemplate(manager);
            var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory=new JpaRepositoryFactory(em);
            var tokens=factory.getRepository(DeviceTokenRepository.class);
            var notifications=factory.getRepository(NotificationRepository.class);
            var deliveries=factory.getRepository(DeliveryRepository.class);
            var devices=new DeviceTokenService(tokens,clock);
            var prefs=mock(NotificationPreferenceCheck.class);
            when(prefs.deliveryProfile(any(),eq(NotificationCategory.SECURITY_ALERT))).thenReturn(Optional.of(
                    new NotificationPreferenceCheck.DeliveryProfile(true,false,false,"GENERIC","en",null)));
            var gateway=mock(PushGateway.class);var sender=mock(PushSender.class);
            when(gateway.sender("FCM")).thenReturn(Optional.of(sender));
            var worker=new NotificationDeliveryService(deliveries,tokens,notifications,prefs,gateway,mock(MailSender.class),
                    PropertiesFixture.defaults(),clock,mock(SocialGraph.class),mock(NotificationUnreadCounter.class));
            var first=tx.execute(s -> devices.register(principal(a),token,"FCM","android",null,null));
            assertThat(first.provider()).isEqualTo("FCM");assertThat(first.platform()).isEqualTo("android");
            tx.executeWithoutResult(s -> tokens.findByTokenForUpdate(token).orElseThrow().recordSuccess(now));
            var repeat=tx.execute(s -> devices.register(principal(a),token,"FCM","android",null,null));
            assertThat(repeat.id()).isEqualTo(first.id());
            assertThat(tx.execute(s -> tokens.findByToken(token).orElseThrow()).getLastSuccessAt()).isEqualTo(now);

            var moved=tx.execute(s -> devices.register(principal(b),token,"FCM","android",null,null));
            assertThat(moved.id()).isEqualTo(first.id());
            var stored=tx.execute(s -> tokens.findByToken(token).orElseThrow());
            assertThat(stored.getUserId()).isEqualTo(b);
            assertThat(stored.getLastSuccessAt()).isNull();
            assertThat(tx.<List<DeviceTokenEntity>>execute(s -> devices.active(a))).isEmpty();
            assertThatThrownBy(() -> tx.executeWithoutResult(s -> devices.unregister(principal(a),token)))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));
            assertThat(tx.execute(s -> tokens.findByToken(token).orElseThrow()).getUserId()).isEqualTo(b);

            UUID old=enqueue(tx,em,a,now,noteIds,deliveryIds);
            tx.executeWithoutResult(s -> worker.process(old));
            assertThat(tx.execute(s -> deliveries.findById(old).orElseThrow()).getErrorCode()).isEqualTo("NO_DEVICE");
            verifyNoInteractions(sender);

            // A delivery for the current owner and ordinary account switch serialize on the same install.
            UUID inFlight=enqueue(tx,em,b,now,noteIds,deliveryIds);
            var providerEntered=new CountDownLatch(1);var allowProvider=new CountDownLatch(1);var moveStarted=new CountDownLatch(1);
            when(sender.send(eq(token),any(PushSender.PushMessage.class))).thenAnswer(call -> {
                providerEntered.countDown();if(!allowProvider.await(20,TimeUnit.SECONDS))throw new AssertionError("fixture timed out");
                return PushSender.Result.sent("synthetic-receipt");
            });
            var pool=Executors.newFixedThreadPool(2);
            try{
                var sent=pool.submit(() -> {tx.executeWithoutResult(s -> worker.process(inFlight));return true;});
                assertThat(providerEntered.await(20,TimeUnit.SECONDS)).isTrue();
                var switcher=pool.submit(() -> {moveStarted.countDown();return tx.execute(s -> devices.register(principal(c),token,"FCM","android",null,null));});
                assertThat(moveStarted.await(20,TimeUnit.SECONDS)).isTrue();
                assertThatThrownBy(() -> switcher.get(150,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                allowProvider.countDown();assertThat(sent.get(20,TimeUnit.SECONDS)).isTrue();
                assertThat(switcher.get(20,TimeUnit.SECONDS).id()).isEqualTo(first.id());
                assertThat(tx.execute(s -> deliveries.findById(inFlight).orElseThrow()).getStatus()).isEqualTo("SENT");
                assertThat(tx.execute(s -> tokens.findByToken(token).orElseThrow()).getLastSuccessAt()).isNull();
                assertThat(tx.execute(s -> tokens.findByToken(token).orElseThrow()).getUserId()).isEqualTo(c);
                UUID oldAgain=enqueue(tx,em,b,now,noteIds,deliveryIds);
                tx.executeWithoutResult(s -> worker.process(oldAgain));
                assertThat(tx.execute(s -> deliveries.findById(oldAgain).orElseThrow()).getErrorCode()).isEqualTo("NO_DEVICE");
                verify(sender,times(1)).send(eq(token),any(PushSender.PushMessage.class));

                var gate=new CountDownLatch(1);
                var x=pool.submit(() -> {gate.await();return tx.execute(s -> devices.register(principal(c),second,"FCM","android",null,null));});
                var y=pool.submit(() -> {gate.await();return tx.execute(s -> devices.register(principal(c),second,"FCM","android",null,null));});
                gate.countDown();assertThat(x.get(20,TimeUnit.SECONDS).id()).isEqualTo(y.get(20,TimeUnit.SECONDS).id());
                assertThat(tx.<Long>execute(s -> tokens.countActiveForUser(c))).isEqualTo(2);
            }finally{allowProvider.countDown();pool.shutdownNow();}
            assertThatThrownBy(() -> tx.executeWithoutResult(s -> devices.unregister(principal(b),token)))
                    .isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));
            tx.executeWithoutResult(s -> devices.unregister(principal(c),token));
            assertThat(tx.<Optional<DeviceTokenEntity>>execute(s -> tokens.findByToken(token))).isEmpty();
        }finally{
            deliveryIds.forEach(id -> jdbc.update("DELETE FROM notifications_delivery WHERE id=?",id));
            noteIds.forEach(id -> jdbc.update("DELETE FROM notifications_notification WHERE id=?",id));
            jdbc.update("DELETE FROM notifications_device_token WHERE token IN (?,?)",token,second);
        }
    }

    private static UUID enqueue(TransactionTemplate tx,jakarta.persistence.EntityManager em,UUID owner,Instant now,
                                List<UUID> noteIds,List<UUID> deliveryIds){
        var note=new NotificationEntity(UUID.randomUUID(),owner,NotificationCategory.SECURITY_ALERT,null,null,null,"{}",now);
        var delivery=DeliveryEntity.pending(UUID.randomUUID(),note.getId(),owner,DeliveryEntity.Channel.PUSH,now);
        tx.executeWithoutResult(s -> {em.persist(note);em.persist(delivery);});
        noteIds.add(note.getId());deliveryIds.add(delivery.getId());return delivery.getId();
    }
    private static NexoraPrincipal principal(UUID user){
        return new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
