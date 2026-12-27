package com.nexora.pages.domain;

import com.nexora.identity.domain.CurrentRoleAuthorityService;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.infrastructure.*;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.testing.PropertiesFixture;
import com.nexora.testing.ThrowawayPostgres;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.cfg.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.*;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Actual synthetic page-owner and role-write coordination in separate transactions. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PageOwnershipRoleDbTest {
    private static final Instant NOW = Instant.parse("2026-12-26T10:00:00Z");

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void transferMustProtectNewOwnerAgainstRoleChange(boolean remove) throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var transfer = pool.submit(() -> f.tx.execute(s -> {
                var receipt = f.service.transferOwnership(f.owner, f.page, f.heir.userId());
                held.countDown(); await(release); return receipt;
            }));
            try {
                assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                var mutation = pool.submit(() -> f.tx.executeWithoutResult(s -> {
                    if (remove) f.service.removeRole(f.admin, f.page, f.heir.userId());
                    else f.service.assignRole(f.admin, f.page, f.heir.userId(), PageRole.EDITOR);
                }));
                assertThatThrownBy(() -> mutation.get(500, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(transfer.get(30, TimeUnit.SECONDS).ownerUserId()).isEqualTo(f.heir.userId());
                reject(mutation, ErrorCode.VALIDATION_FAILED);
                assertThat(f.currentOwner()).isEqualTo(f.heir.userId());
                assertThat(f.role(f.heir.userId())).contains("ADMIN");
                assertThat(f.role(f.owner.userId())).contains("ADMIN");
            } finally { release.countDown(); }
        }
    }

    @Test void demotionWinningBeforeTransferRefusesFormerAdmin() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var demote = pool.submit(() -> f.tx.execute(s -> {
                var roster = f.service.assignRole(f.admin, f.page, f.heir.userId(), PageRole.EDITOR);
                held.countDown(); await(release); return roster;
            }));
            try {
                assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                var transfer = pool.submit(() -> f.tx.execute(s -> f.service.transferOwnership(f.owner, f.page, f.heir.userId())));
                assertThatThrownBy(() -> transfer.get(500, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                demote.get(30, TimeUnit.SECONDS);
                reject(transfer, ErrorCode.VALIDATION_FAILED);
                assertThat(f.currentOwner()).isEqualTo(f.owner.userId());
                assertThat(f.role(f.heir.userId())).contains("EDITOR");
            } finally { release.countDown(); }
        }
    }

    @Test void revokedActorCannotGrantAfterWaitingOnPage() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            UUID newMember = UUID.randomUUID();
            var revoke = pool.submit(() -> f.tx.execute(s -> {
                var roster = f.service.assignRole(f.owner, f.page, f.admin.userId(), PageRole.EDITOR);
                held.countDown(); await(release); return roster;
            }));
            try {
                assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                var stale = pool.submit(() -> f.tx.execute(s -> f.service.assignRole(f.admin, f.page, newMember, PageRole.EDITOR)));
                assertThatThrownBy(() -> stale.get(500, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                revoke.get(30, TimeUnit.SECONDS);
                reject(stale, ErrorCode.FORBIDDEN);
                assertThat(f.role(newMember)).isEmpty();
                assertThat(f.role(f.admin.userId())).contains("EDITOR");
            } finally { release.countDown(); }
        }
    }

    @Test void concurrentRoleGrantsAtCapCommitOnlyOne() throws Exception {
        try (var f = new Fixture(); var pool = Executors.newFixedThreadPool(2)) {
            f.tx.executeWithoutResult(s -> {
                for (int i = 3; i < PageService.MAX_ROLE_HOLDERS - 1; i++) {
                    f.roles.save(PageRoleEntity.of(f.page, UUID.randomUUID(), PageRole.EDITOR,
                            f.owner.userId(), NOW));
                }
            });
            UUID first = UUID.randomUUID(), second = UUID.randomUUID();
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            var grant = pool.submit(() -> f.tx.execute(s -> {
                var roster = f.service.assignRole(f.owner, f.page, first, PageRole.EDITOR);
                held.countDown(); await(release); return roster;
            }));
            try {
                assertThat(held.await(20, TimeUnit.SECONDS)).isTrue();
                var next = pool.submit(() -> f.tx.execute(s -> f.service.assignRole(f.admin, f.page, second, PageRole.EDITOR)));
                assertThatThrownBy(() -> next.get(500, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                grant.get(30, TimeUnit.SECONDS);
                reject(next, ErrorCode.CONFLICT);
                assertThat(f.count()).isEqualTo(PageService.MAX_ROLE_HOLDERS);
                assertThat(f.role(first)).contains("EDITOR");
                assertThat(f.role(second)).isEmpty();
            } finally { release.countDown(); }
        }
    }

    private static void reject(Future<?> future, ErrorCode expected) {
        assertThatThrownBy(() -> future.get(30, TimeUnit.SECONDS)).isInstanceOfSatisfying(
                ExecutionException.class, e -> assertThat(e.getCause()).isInstanceOfSatisfying(
                        NexoraException.class, n -> assertThat(n.code()).isEqualTo(expected)));
    }

    private static void await(CountDownLatch gate) {
        try {
            if (!gate.await(30, TimeUnit.SECONDS)) throw new AssertionError("fixture timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }

    private static NexoraPrincipal principal() {
        return new NexoraPrincipal(UUID.randomUUID(), UUID.randomUUID(), Set.of(), Set.of(), NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        final UUID page = UUID.randomUUID();
        final NexoraPrincipal owner = principal(), heir = principal(), admin = principal();
        final JdbcTemplate jdbc;
        final EntityManagerFactory emf;
        final TransactionTemplate tx;
        final PageRoleRepository roles;
        final PageService service;

        Fixture() {
            var ds = ThrowawayPostgres.dataSource();
            jdbc = new JdbcTemplate(ds);
            var cfg = new Configuration().addAnnotatedClass(PageEntity.class)
                    .addAnnotatedClass(PageRoleEntity.class).addAnnotatedClass(PageFollowerEntity.class)
                    .addAnnotatedClass(VerificationRequestEntity.class);
            cfg.getProperties().put("hibernate.connection.datasource", ds);
            cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
            emf = cfg.buildSessionFactory();
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            tx = new TransactionTemplate(manager);
            var factory = new JpaRepositoryFactory(SharedEntityManagerCreator.createSharedEntityManager(emf));
            var pages = factory.getRepository(PageRepository.class);
            roles = factory.getRepository(PageRoleRepository.class);
            var followers = factory.getRepository(PageFollowerRepository.class);
            var verifications = factory.getRepository(VerificationRequestRepository.class);
            var props = PropertiesFixture.defaults();
            var clock = Clock.fixed(NOW, ZoneOffset.UTC);
            service = new PageService(pages, roles, followers, verifications, new PageAuthority(pages, roles),
                    new PageProjector(roles, followers, mock(ProfileSummaries.class)), mock(RateLimiter.class),
                    mock(DomainEventPublisher.class), new SignedCursor(props, clock), props, new ObjectMapper(), clock, new CurrentRoleAuthorityService(jdbc,clock));
            String heirHandle="pf"+heir.userId().toString().replace("-","").substring(0,19);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                    VALUES (?,?,?,?,'ACTIVE','ADULT_18_PLUS','ROW')
                    """,heir.userId(),heirHandle,heirHandle,"Synthetic heir");
            jdbc.update("""
                    INSERT INTO identity_user_role(id,user_id,role,granted_at)
                    VALUES (?,?,'CREATOR',?)
                    """,UUID.randomUUID(),heir.userId(),java.sql.Timestamp.from(NOW.minusSeconds(60)));
            tx.executeWithoutResult(s -> {
                pages.saveAndFlush(PageEntity.create(page, "fixture-"+page, "Synthetic page", "Creator",
                        "Synthetic description", owner.userId(), NOW));
                roles.save(PageRoleEntity.founder(page, owner.userId(), NOW));
                roles.save(PageRoleEntity.of(page, heir.userId(), PageRole.ADMIN, owner.userId(), NOW));
                roles.save(PageRoleEntity.of(page, admin.userId(), PageRole.ADMIN, owner.userId(), NOW));
            });
        }

        UUID currentOwner() {
            return jdbc.queryForObject("SELECT owner_user_id FROM pages_page WHERE id=?", UUID.class, page);
        }

        Optional<String> role(UUID user) {
            return jdbc.query("SELECT role FROM pages_role WHERE page_id=? AND user_id=?",
                    (rs, number) -> rs.getString(1), page, user).stream().findFirst();
        }

        int count() {
            return jdbc.queryForObject("SELECT count(*) FROM pages_role WHERE page_id=?", Integer.class, page);
        }

        @Override public void close() {
            jdbc.update("DELETE FROM pages_page WHERE id=?", page);
            jdbc.update("DELETE FROM identity_user_role WHERE user_id=?",heir.userId());
            jdbc.update("DELETE FROM identity_user WHERE id=?",heir.userId());
            emf.close();
        }
    }
}
