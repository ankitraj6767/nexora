package com.nexora.users.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.notifications.api.NotificationCategory;
import com.nexora.platform.PlatformConfiguration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.outbound.PushGateway;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import com.nexora.users.api.NotificationPreferences;
import com.nexora.users.infrastructure.NotificationSettingStore;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.*;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Own-device partial-write receipts with actual PostgreSQL row locking; no outbound provider configured. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class NotificationPreferenceWriteDbTest {
    private static final Instant NOW=Instant.parse("2026-12-01T10:00:00.123456Z");

    @Test void concurrentFirstAndExistingPartialWritesPreserveDisjointChoices() throws Exception {
        try(var f=new Fixture();var pool=Executors.newFixedThreadPool(2)) {
            assertThat(f.read().customised()).isFalse();
            var initial=ordered(pool,f,
                    new NotificationPreferenceService.Command(Map.of("REACTION",Set.of("IN_APP")),null,null,null,null),
                    new NotificationPreferenceService.Command(Map.of("COMMENT",Set.of("EMAIL")),"GENERIC",null,null,null));
            assertThat(initial.getFirst().customised()).isTrue();
            assertThat(category(initial.getFirst(),"REACTION")).isEqualTo(new NotificationPreferenceService.CategoryView("REACTION",true,false,false));
            var merged=initial.get(1);
            assertThat(merged.customised()).isTrue();assertThat(merged.previewMode()).isEqualTo("GENERIC");
            assertThat(category(merged,"REACTION")).isEqualTo(new NotificationPreferenceService.CategoryView("REACTION",true,false,false));
            assertThat(category(merged,"COMMENT")).isEqualTo(new NotificationPreferenceService.CategoryView("COMMENT",false,false,true));
            assertThat(f.read()).isEqualTo(merged);
            assertThat(f.rows()).isOne();

            var existing=ordered(pool,f,
                    new NotificationPreferenceService.Command(Map.of("FRIEND_REQUEST",Set.of("PUSH")),null,22,7,null),
                    new NotificationPreferenceService.Command(Map.of("MESSAGE",Set.of()),"SENDER_ONLY",null,null,null));
            var current=existing.get(1);
            assertThat(current.previewMode()).isEqualTo("SENDER_ONLY");
            assertThat(current.quietHoursStart()).isEqualTo(22);assertThat(current.quietHoursEnd()).isEqualTo(7);
            assertThat(category(current,"REACTION")).isEqualTo(category(merged,"REACTION"));
            assertThat(category(current,"COMMENT")).isEqualTo(category(merged,"COMMENT"));
            assertThat(category(current,"FRIEND_REQUEST")).isEqualTo(new NotificationPreferenceService.CategoryView("FRIEND_REQUEST",false,true,false));
            assertThat(category(current,"MESSAGE")).isEqualTo(new NotificationPreferenceService.CategoryView("MESSAGE",false,false,false));
            assertThat(f.read()).isEqualTo(current);
            assertThat(f.rows()).isOne();
            var cleared=f.update(new NotificationPreferenceService.Command(null,null,null,null,true));
            assertThat(cleared.quietHoursStart()).isNull();assertThat(cleared.quietHoursEnd()).isNull();
            assertThat(category(cleared,"FRIEND_REQUEST")).isEqualTo(category(current,"FRIEND_REQUEST"));
            assertThat(f.read()).isEqualTo(cleared);
            verifyNoInteractions(f.accounts);
            verify(f.push,atLeastOnce()).available();verifyNoMoreInteractions(f.push);
        }
    }

    @Test void invalidFirstPatchAndUnknownExistingDocumentNeverOverwriteChoices() {
        try(var f=new Fixture()) {
            assertCode(ErrorCode.VALIDATION_FAILED,()->f.update(new NotificationPreferenceService.Command(
                    Map.of("SECURITY_ALERT",Set.of()),null,null,null,null)));
            assertThat(f.rows()).isZero();
            assertCode(ErrorCode.VALIDATION_FAILED,()->f.update(new NotificationPreferenceService.Command(null,null,22,null,null)));
            assertThat(f.rows()).isZero();
            var patch=new NotificationPreferenceService.Command(null,"GENERIC",null,null,null);
            for(String invalid:List.of("{\"REACTION\":\"not-an-array\"}","{\"FUTURE_CATEGORY\":[\"EMAIL\"]}",
                    "{\"REACTION\":[\"FUTURE_CHANNEL\"]}","[]")) {
                f.seed(invalid,null,null);
                String before=f.signature();
                assertCode(ErrorCode.DEPENDENCY_UNAVAILABLE,()->f.update(patch));
                assertThat(f.signature()).isEqualTo(before);
            }
            // A one-edge quiet window is an invalid document even if an old SQL CHECK permitted NULL.
            f.seed("{\"REACTION\":[]}",22,null);
            String before=f.signature();
            assertCode(ErrorCode.DEPENDENCY_UNAVAILABLE,()->f.update(patch));
            assertThat(f.signature()).isEqualTo(before);
            // Existing critical keys are deliberately stripped, never honoured as disabled.
            f.seed("{\"SECURITY_ALERT\":[],\"REACTION\":[]}",null,null);
            var normal=f.update(patch);
            assertThat(normal.previewMode()).isEqualTo("GENERIC");
            assertThat(category(normal,"REACTION")).isEqualTo(new NotificationPreferenceService.CategoryView("REACTION",false,false,false));
            assertThat(normal.categories()).noneMatch(c -> c.category().equals("SECURITY_ALERT"));
            assertThat(f.jdbc.queryForObject("SELECT jsonb_exists(preferences,'SECURITY_ALERT') FROM users_notification_setting WHERE user_id=?",Boolean.class,f.user)).isFalse();
            assertThat(f.store.load(f.user).allows(NotificationCategory.SECURITY_ALERT,NotificationPreferences.Channel.IN_APP)).isTrue();
            assertThat(f.store.load(f.user).allows(NotificationCategory.SECURITY_ALERT,NotificationPreferences.Channel.PUSH)).isTrue();
            assertThat(f.store.load(f.user).allows(NotificationCategory.SECURITY_ALERT,NotificationPreferences.Channel.EMAIL)).isTrue();
            verifyNoInteractions(f.accounts);
        }
    }

    private static List<NotificationPreferenceService.View> ordered(ExecutorService pool,Fixture f,
            NotificationPreferenceService.Command first,NotificationPreferenceService.Command second)throws Exception {
        var written=new CountDownLatch(1);var started=new CountDownLatch(1);var release=new CountDownLatch(1);
        var a=pool.submit(()->f.tx.execute(s->{var receipt=f.service.update(f.actor,first);written.countDown();
            try{if(!release.await(20,TimeUnit.SECONDS))throw new IllegalStateException("fixture timeout");}
            catch(InterruptedException ex){Thread.currentThread().interrupt();throw new IllegalStateException(ex);}return receipt;}));
        try {
            assertThat(written.await(20,TimeUnit.SECONDS)).isTrue();
            var b=pool.submit(()->{started.countDown();return f.update(second);});
            assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
            // A second receipt cannot be computed from a stale first snapshot while the first row lock is held.
            assertThatThrownBy(()->b.get(200,TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
            release.countDown();return List.of(a.get(30,TimeUnit.SECONDS),b.get(30,TimeUnit.SECONDS));
        } finally {release.countDown();}
    }

    private static NotificationPreferenceService.CategoryView category(NotificationPreferenceService.View view,String name) {
        return view.categories().stream().filter(c->c.category().equals(name)).findFirst().orElseThrow();
    }
    private static void assertCode(ErrorCode code,Runnable op) {
        assertThatThrownBy(op::run).isInstanceOfSatisfying(NexoraException.class,e->assertThat(e.code()).isEqualTo(code));
    }
    private static final class Fixture implements AutoCloseable {
        final UUID user=UUID.randomUUID();final JdbcTemplate jdbc=ThrowawayPostgres.jdbc();
        final TransactionTemplate tx=new TransactionTemplate(ThrowawayPostgres.transactions());
        final AccountDirectory accounts=mock(AccountDirectory.class);final PushGateway push=mock(PushGateway.class);
        final NotificationSettingStore store=new NotificationSettingStore(jdbc,new PlatformConfiguration().nexoraObjectMapper());
        final NotificationPreferenceService service=new NotificationPreferenceService(store,Clock.fixed(NOW,ZoneOffset.UTC),accounts,push,PropertiesFixture.defaults());
        final NexoraPrincipal actor=new NexoraPrincipal(user,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
        NotificationPreferenceService.View update(NotificationPreferenceService.Command command){return tx.execute(s->service.update(actor,command));}
        NotificationPreferenceService.View read(){return tx.execute(s->service.read(actor));}
        int rows(){return jdbc.queryForObject("SELECT count(*) FROM users_notification_setting WHERE user_id=?",Integer.class,user);}
        void seed(String json,Integer start,Integer end){jdbc.update("""
                INSERT INTO users_notification_setting(user_id,preferences,preview_mode,quiet_hours_start,quiet_hours_end)
                VALUES (?,?::jsonb,'SENDER_ONLY',?,?) ON CONFLICT(user_id) DO UPDATE SET preferences=EXCLUDED.preferences,
                preview_mode=EXCLUDED.preview_mode,quiet_hours_start=EXCLUDED.quiet_hours_start,quiet_hours_end=EXCLUDED.quiet_hours_end
                """,user,json,start,end);}
        String signature(){return jdbc.queryForObject("SELECT preferences::text || ':' || preview_mode || ':' || coalesce(quiet_hours_start::text,'null') || ':' || coalesce(quiet_hours_end::text,'null') || ':' || updated_at::text FROM users_notification_setting WHERE user_id=?",String.class,user);}
        @Override public void close(){jdbc.update("DELETE FROM users_notification_setting WHERE user_id=?",user);}
    }
}
