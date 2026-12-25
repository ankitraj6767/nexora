package com.nexora.notifications.domain;
import java.time.*;
import java.util.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.notifications.api.NotificationCategory;
import com.nexora.notifications.infrastructure.*;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.outbound.*;
import com.nexora.testing.PropertiesFixture;
import com.nexora.users.domain.NotificationPreferenceService;
import com.nexora.users.infrastructure.NotificationSettingStore;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.ConnectionCallback;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.transaction.support.TransactionTemplate;
import static org.mockito.Mockito.*;
import static org.assertj.core.api.Assertions.*;
/** Uses the migrated disposable PG instance; no external delivery client is configured. */
@EnabledIfEnvironmentVariable(named = com.nexora.testing.ThrowawayPostgres.URL_ENV, matches = ".+")
class NotificationPreferenceDeliveryDbTest {
    static final Instant NOW=Instant.parse("2026-01-12T12:00:00Z");
    static final class Time extends Clock {
            Instant now=NOW; public ZoneId getZone(){return ZoneOffset.UTC;}
            public Clock withZone(ZoneId zone){return Clock.fixed(now,zone);} public Instant instant(){return now;}
    }
    @Test
    void discretionaryDeliveryRetriesThroughAnActualSqlErrorWithoutCallingProviders() {
        var primary=com.nexora.testing.ThrowawayPostgres.dataSource();
        var replica=mock(javax.sql.DataSource.class);
        var properties=new com.nexora.platform.persistence.routing.ReplicaRoutingProperties(
                        "jdbc:postgresql://dummy.invalid/isolated","fixture","x",Duration.ofSeconds(5),Duration.ofSeconds(2),
                        Duration.ofSeconds(2),4,0,Duration.ofSeconds(1));
        var health=mock(com.nexora.platform.persistence.routing.ReplicaHealthMonitor.class);
        var pins=mock(com.nexora.platform.persistence.routing.PrimaryPinStore.class);
        var routing=new com.nexora.platform.persistence.routing.ReadReplicaRoutingDataSource(
                        primary,replica,health,pins,properties.pinWindow(),null);
        var ds=new org.springframework.jdbc.datasource.LazyConnectionDataSourceProxy(routing);
        ds.setDefaultAutoCommit(true);
        ds.setDefaultTransactionIsolation(java.sql.Connection.TRANSACTION_READ_COMMITTED);
        var j=new JdbcTemplate(ds);
        var preferenceJdbc = new FaultingPreferenceJdbc(ds);
        var c=new Configuration().addAnnotatedClass(DeliveryEntity.class);
        c.getProperties().put("hibernate.connection.datasource",ds);
        c.setProperty("hibernate.hbm2ddl.auto","validate");
        try(EntityManagerFactory emf=c.buildSessionFactory()){
            var manager=new JpaTransactionManager(emf); manager.setJpaDialect(new org.springframework.orm.jpa.vendor.HibernateJpaDialect()); manager.setDataSource(ds); manager.afterPropertiesSet();
            var tx=new TransactionTemplate(manager); var em=SharedEntityManagerCreator.createSharedEntityManager(emf);
            var deliveries=new JpaRepositoryFactory(em).getRepository(DeliveryRepository.class);
            var devices=mock(DeviceTokenRepository.class); var notes=mock(NotificationRepository.class);
            var push=mock(PushGateway.class); var mail=mock(MailSender.class); var props=PropertiesFixture.defaults(); var time=new Time();
            var prefs=new NotificationPreferenceService(new NotificationSettingStore(preferenceJdbc,new ObjectMapper()),time,mock(AccountDirectory.class),push,props);
            var target=new NotificationDeliveryService(deliveries,devices,notes,prefs,push,mail,props,time,mock(com.nexora.socialgraph.api.SocialGraph.class), mock(NotificationUnreadCounter.class));
            var proxy=new org.springframework.transaction.interceptor.TransactionProxyFactoryBean();
            proxy.setTransactionManager(manager);
            proxy.setTarget(target); proxy.setProxyTargetClass(true);
            var attributes=new Properties();
            attributes.setProperty("claim","PROPAGATION_REQUIRED");
            attributes.setProperty("process","PROPAGATION_REQUIRED");
            proxy.setTransactionAttributes(attributes); proxy.afterPropertiesSet();
            var service=(NotificationDeliveryService) proxy.getObject();
            var worker=new NotificationDeliveryWorker(service);
            var user=UUID.randomUUID();
            var note=new NotificationEntity(UUID.randomUUID(),user,NotificationCategory.FRIEND_REQUEST,null,null,null,"{}",NOW);
            when(notes.findOwned(note.getId(),user)).thenReturn(Optional.of(note));
            var row=DeliveryEntity.pending(UUID.randomUUID(),note.getId(),user,DeliveryEntity.Channel.EMAIL,NOW);
            j.update("insert into users_notification_setting values (?, ?::jsonb, 'GENERIC', null, null)",user,"{\"FRIEND_REQUEST\":[\"IN_APP\"]}");
            tx.executeWithoutResult(s -> em.persist(row));
            preferenceJdbc.failRead = true;
            worker.drain();
            assertThat(j.queryForObject("select status from notifications_delivery where id=?",String.class,row.getId())).isEqualTo("PENDING");
            assertThat(j.queryForObject("select attempts from notifications_delivery where id=?",Integer.class,row.getId())).isOne();
            assertThat(j.queryForObject("select error_code from notifications_delivery where id=?",String.class,row.getId())).isEqualTo("PREFERENCES_UNAVAILABLE");
            assertThat(j.queryForObject("select extract(epoch from next_attempt_at)::bigint from notifications_delivery where id=?",Long.class,row.getId()))
                            .isEqualTo(NOW.plusSeconds(30).getEpochSecond());
            worker.drain();
            assertThat(j.queryForObject("select attempts from notifications_delivery where id=?",Integer.class,row.getId())).isOne();
            preferenceJdbc.failRead = false;
            time.now=NOW.plusSeconds(31);
            worker.drain();
            assertThat(j.queryForObject("select status || ':' || error_code from notifications_delivery where id=?",String.class,row.getId())).isEqualTo("SUPPRESSED:PREFERENCE");
            verifyNoInteractions(push,mail,devices,replica);

            var ceiling=DeliveryEntity.pending(UUID.randomUUID(),note.getId(),user,DeliveryEntity.Channel.PUSH,time.now);
            tx.executeWithoutResult(s -> em.persist(ceiling));
            preferenceJdbc.failRead = true;
            for(int attempt=1;attempt<=5;attempt++){
                worker.drain();
                assertThat(j.queryForObject("select attempts from notifications_delivery where id=?",Integer.class,ceiling.getId())).isEqualTo(attempt);
                if(attempt<5) time.now=time.now.plusSeconds(30L<<(attempt-1));
            }
            assertThat(j.queryForObject("select status || ':' || error_code from notifications_delivery where id=?",String.class,ceiling.getId()))
                    .isEqualTo("DEAD_LETTERED:PREFERENCES_UNAVAILABLE");
            assertThat(j.queryForObject("select next_attempt_at is null from notifications_delivery where id=?",Boolean.class,ceiling.getId())).isTrue();
            preferenceJdbc.failRead = false;
            time.now=time.now.plusSeconds(600); worker.drain();
            assertThat(j.queryForObject("select attempts from notifications_delivery where id=?",Integer.class,ceiling.getId())).isEqualTo(5);
            verifyNoInteractions(push,mail,devices,replica);
            j.update("delete from notifications_delivery where id in (?, ?)",row.getId(),ceiling.getId());
            j.update("delete from users_notification_setting where user_id = ?",user);
        }
    }
    private static final class FaultingPreferenceJdbc extends JdbcTemplate {
        private boolean failRead;
        FaultingPreferenceJdbc(javax.sql.DataSource dataSource) { super(dataSource); }

        @Override
        public <T> T execute(ConnectionCallback<T> callback) {
            if (!failRead) return super.execute(callback);
            return super.execute((ConnectionCallback<T>) connection -> {
                Connection fixture = (Connection) Proxy.newProxyInstance(Connection.class.getClassLoader(),
                                new Class<?>[] {Connection.class}, (self, method, args) -> {
                                    // Only the bound preference statement faults, with a real PostgreSQL error on this transaction.
                                    // The invalid source is deliberately confined to this connection; no schema is renamed.
                                    if ("prepareStatement".equals(method.getName()) && args != null && args.length == 1
                                                    && args[0] instanceof String sql && sql.stripLeading().startsWith("SELECT preferences::text")) {
                                        return connection.prepareStatement("SELECT ?::uuid FROM nexora_synthetic_unavailable_preference_source");
                                    }
                                    try { return method.invoke(connection, args); }
                                    catch (InvocationTargetException error) { throw error.getCause(); }
                                });
                return callback.doInConnection(fixture);
            });
        }
    }

}
