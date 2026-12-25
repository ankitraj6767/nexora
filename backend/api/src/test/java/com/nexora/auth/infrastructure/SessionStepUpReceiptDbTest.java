package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.SessionEntity;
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

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class SessionStepUpReceiptDbTest {

    @Test
    void ownerStepUpIsMonotonicAndRevocationIsTerminal() {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(SessionEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        var id = UUID.randomUUID();
        var owner = UUID.randomUUID();
        var now = Instant.parse("2026-12-01T10:00:00Z");
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var sessions = new JpaRepositoryFactory(em).getRepository(SessionRepository.class);

            tx.executeWithoutResult(s -> em.persist(SessionEntity.open(id, owner, null,
                    "web", null, null, null, null, new String[]{"pwd"}, now)));
            assertThat(tx.<Integer>execute(s -> sessions.recordStepUpIfLive(id, UUID.randomUUID(), "otp", now.plusSeconds(1)))).isZero();
            assertThat(tx.<SessionEntity>execute(s -> sessions.findLive(id, owner).orElseThrow()).getLastStepUpAt()).isNull();

            assertThat(tx.<Integer>execute(s -> sessions.recordStepUpIfLive(id, owner, "otp", now.plusSeconds(5)))).isOne();
            assertThat(tx.<Integer>execute(s -> sessions.recordStepUpIfLive(id, owner, "webauthn", now.plusSeconds(7)))).isOne();
            assertThat(tx.<Integer>execute(s -> sessions.recordStepUpIfLive(id, owner, "otp", now.plusSeconds(2)))).isOne();
            var live = tx.<SessionEntity>execute(s -> sessions.findLive(id, owner).orElseThrow());
            assertThat(live.getAuthMethods()).containsExactly("pwd", "otp", "webauthn");
            assertThat(live.getLastStepUpAt()).isEqualTo(now.plusSeconds(7));

            assertThat(tx.<Integer>execute(s -> sessions.revokeById(id, "FIXTURE", now.plusSeconds(9)))).isOne();
            assertThat(tx.<Integer>execute(s -> sessions.recordStepUpIfLive(id, owner, "otp", now.plusSeconds(10)))).isZero();
            var revoked = tx.<SessionEntity>execute(s -> sessions.findById(id).orElseThrow());
            assertThat(revoked.getRevokedAt()).isEqualTo(now.plusSeconds(9));
            assertThat(revoked.getRevokeReason()).isEqualTo("FIXTURE");
            assertThat(revoked.getLastStepUpAt()).isEqualTo(now.plusSeconds(7));
        } finally {
            new JdbcTemplate(ds).update("DELETE FROM auth_session WHERE id = ? AND user_id = ?", id, owner);
        }
    }
}
