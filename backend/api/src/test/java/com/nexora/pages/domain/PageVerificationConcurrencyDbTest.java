package com.nexora.pages.domain;

import com.nexora.identity.domain.CurrentRoleAuthorityService;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.pages.api.PageEvents;
import com.nexora.pages.api.PageRole;
import com.nexora.pages.api.PageState;
import com.nexora.pages.infrastructure.PageFollowerRepository;
import com.nexora.pages.infrastructure.PageRepository;
import com.nexora.pages.infrastructure.PageRoleRepository;
import com.nexora.pages.infrastructure.VerificationRequestRepository;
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
import org.springframework.data.jpa.repository.support.JpaRepositoryFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.orm.jpa.JpaTransactionManager;
import org.springframework.orm.jpa.SharedEntityManagerCreator;
import org.springframework.orm.jpa.vendor.HibernateJpaDialect;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.isA;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;

/** Actual page and verification mutations in concurrent transactions on a private migrated PostgreSQL. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class PageVerificationConcurrencyDbTest {
    @Test
    void pageFirstLockSerializesIntakeDecisionsAndOtherPageStateMutations() throws Exception {
        var ds = ThrowawayPostgres.dataSource();
        var cfg = new Configuration().addAnnotatedClass(PageEntity.class)
                .addAnnotatedClass(PageRoleEntity.class).addAnnotatedClass(PageFollowerEntity.class)
                .addAnnotatedClass(VerificationRequestEntity.class);
        cfg.getProperties().put("hibernate.connection.datasource", ds);
        cfg.setProperty("hibernate.hbm2ddl.auto", "validate");
        UUID ownerId = UUID.randomUUID(), adminId = UUID.randomUUID(), outsiderId = UUID.randomUUID(),
                staffOneId = UUID.randomUUID(), staffTwoId = UUID.randomUUID();
        UUID intake = UUID.randomUUID(), rejectFirst = UUID.randomUUID(), state = UUID.randomUUID(),
                editRace = UUID.randomUUID(), revokeRace = UUID.randomUUID(), withdrawRace = UUID.randomUUID(),
                transferRace = UUID.randomUUID(), deleteRace = UUID.randomUUID(), privacy = UUID.randomUUID();
        List<UUID> ids = List.of(intake,rejectFirst,state,editRace,revokeRace,withdrawRace,transferRace,deleteRace,privacy);
        Instant now = Instant.parse("2026-12-01T10:00:00Z");
        var jdbc = new JdbcTemplate(ds);
        var mapper = new ObjectMapper();
        try (EntityManagerFactory emf = cfg.buildSessionFactory()) {
            var manager = new JpaTransactionManager(emf);
            manager.setJpaDialect(new HibernateJpaDialect());
            manager.setDataSource(ds);
            manager.afterPropertiesSet();
            var tx = new TransactionTemplate(manager);
            var em = SharedEntityManagerCreator.createSharedEntityManager(emf);
            var factory = new JpaRepositoryFactory(em);
            var pages = factory.getRepository(PageRepository.class);
            var roles = factory.getRepository(PageRoleRepository.class);
            var followers = factory.getRepository(PageFollowerRepository.class);
            var verifications = factory.getRepository(VerificationRequestRepository.class);
            var authority = new PageAuthority(pages, roles);
            var projector = new PageProjector(roles, followers, mock(ProfileSummaries.class));
            var props = PropertiesFixture.defaults();
            var events = mock(DomainEventPublisher.class);
            var clock = Clock.fixed(now, ZoneOffset.UTC);
            var service = new PageService(pages,roles,followers,verifications,authority,projector,
                    mock(RateLimiter.class),events,new SignedCursor(props,clock),props,mapper,clock,new CurrentRoleAuthorityService(jdbc,clock));
            var owner = principal(ownerId);
            var admin = principal(adminId);
            var staffOne = principal(staffOneId);
            var staffTwo = principal(staffTwoId);
            // This fixture's transfer-race heir is an actually eligible professional account.
            String heirHandle="pf"+adminId.toString().replace("-","").substring(0,19);
            jdbc.update("""
                    INSERT INTO identity_user(id,handle,handle_normalized,display_name,state,age_band,region)
                    VALUES (?,?,?,?,'ACTIVE','ADULT_18_PLUS','ROW')
                    """,adminId,heirHandle,heirHandle,"Synthetic heir");
            jdbc.update("""
                    INSERT INTO identity_user_role(id,user_id,role,granted_at)
                    VALUES (?,?,'BUSINESS',?)
                    """,UUID.randomUUID(),adminId,java.sql.Timestamp.from(now.minusSeconds(60)));
            tx.executeWithoutResult(s -> {
                for (UUID id : ids) {
                    var page = PageEntity.create(id,"fixture-"+id.toString(),"Synthetic page","Creator",
                            "Synthetic description",ownerId,now);
                    if (!id.equals(state) && !id.equals(transferRace) && !id.equals(privacy)) {
                        page.transitionTo(PageState.PUBLISHED);
                    }
                    em.persist(page);
                    em.persist(PageRoleEntity.founder(id,ownerId,now));
                    em.persist(PageRoleEntity.of(id,adminId,PageRole.ADMIN,ownerId,now));
                }
            });

            // Two admins submit one page. The waiter sees the committed pending request and refuses.
            List<String> evidence = List.of("Synthetic reference one","Synthetic reference two");
            race(tx,jdbc, () -> service.requestVerification(owner,intake,evidence),
                    () -> service.requestVerification(admin,intake,List.of("Second attempt")), ErrorCode.REQUEST_ALREADY_PENDING);
            assertThat(jdbc.queryForObject("SELECT count(*) FROM pages_verification_request WHERE page_id=? AND state='PENDING'",
                    Long.class,intake)).isEqualTo(1L);
            UUID firstRequest = tx.execute(s -> verifications.findPending(intake).orElseThrow().getId());
            String storedEvidence = jdbc.queryForObject("SELECT evidence_refs::text FROM pages_verification_request WHERE id=?",
                    String.class,firstRequest);
            assertThat(mapper.readTree(storedEvidence)).isEqualTo(mapper.valueToTree(evidence));

            // Opposite staff decisions serialize on the same page then the same request.
            race(tx,jdbc, () -> service.decideVerification(staffOne,firstRequest,true,null),
                    () -> service.decideVerification(staffTwo,firstRequest,false,"Synthetic late rejection"),ErrorCode.CONFLICT);
            assertThat(tx.<VerificationRequestEntity.State>execute(s -> verifications.findById(firstRequest).orElseThrow().getState()))
                    .isEqualTo(VerificationRequestEntity.State.APPROVED);
            assertThat(tx.<Boolean>execute(s -> pages.findAnyById(intake).orElseThrow().isVerified())).isTrue();
            verify(events,times(1)).publish(isA(PageEvents.VerificationDecided.class));

            clearInvocations(events);
            UUID rejected = tx.execute(s -> service.requestVerification(owner,rejectFirst,evidence).id());
            race(tx,jdbc, () -> service.decideVerification(staffOne,rejected,false,"Synthetic rejection"),
                    () -> service.decideVerification(staffTwo,rejected,true,null),ErrorCode.CONFLICT);
            assertThat(tx.<VerificationRequestEntity.State>execute(s -> verifications.findById(rejected).orElseThrow().getState()))
                    .isEqualTo(VerificationRequestEntity.State.REJECTED);
            assertThat(tx.<Boolean>execute(s -> pages.findAnyById(rejectFirst).orElseThrow().isVerified())).isFalse();
            verify(events,times(1)).publish(isA(PageEvents.VerificationDecided.class));

            clearInvocations(events);
            // Duplicate publication remains idempotent: only one state transition and one event.
            race(tx,jdbc, () -> service.setState(owner,state,PageState.PUBLISHED),
                    () -> service.setState(admin,state,PageState.PUBLISHED),null);
            assertThat(tx.<PageState>execute(s -> pages.findAnyById(state).orElseThrow().getState())).isEqualTo(PageState.PUBLISHED);
            verify(events,times(1)).publish(isA(PageEvents.PagePublished.class));

            clearInvocations(events);
            // Unpublication wins over verification intake. The latter must recheck the committed state.
            race(tx,jdbc, () -> service.setState(owner,withdrawRace,PageState.UNPUBLISHED),
                    () -> service.requestVerification(admin,withdrawRace,evidence),ErrorCode.VALIDATION_FAILED);
            assertThat(tx.<Optional<VerificationRequestEntity>>execute(s -> verifications.findPending(withdrawRace))).isEmpty();
            assertThat(tx.<PageState>execute(s -> pages.findAnyById(withdrawRace).orElseThrow().getState())).isEqualTo(PageState.UNPUBLISHED);
            verify(events,times(1)).publish(isA(PageEvents.PageWithdrawn.class));

            clearInvocations(events);
            // Hibernate's ordinary full-entity update must not write a stale badge over a staff decision.
            UUID editedRequest = tx.execute(s -> service.requestVerification(owner,editRace,evidence).id());
            race(tx,jdbc, () -> service.decideVerification(staffOne,editedRequest,true,null),
                    () -> service.update(admin,editRace,new PageService.UpdateCommand("Updated synthetic page",
                            null,null,null,null,null,null,null,null,null)),null);
            PageEntity edited = tx.execute(s -> pages.findAnyById(editRace).orElseThrow());
            assertThat(edited.isVerified()).isTrue();
            assertThat(edited.getName()).isEqualTo("Updated synthetic page");
            verify(events,times(1)).publish(isA(PageEvents.VerificationDecided.class));

            clearInvocations(events);
            UUID revoked = tx.execute(s -> service.requestVerification(owner,revokeRace,evidence).id());
            race(tx,jdbc, () -> service.decideVerification(staffOne,revoked,true,null),
                    () -> service.revokeVerification(staffTwo,revokeRace),null);
            assertThat(tx.<Boolean>execute(s -> pages.findAnyById(revokeRace).orElseThrow().isVerified())).isFalse();
            verify(events,times(1)).publish(isA(PageEvents.VerificationDecided.class));

            // Transferring ownership after publication must keep the new state and the allowed heir.
            race(tx,jdbc, () -> service.setState(owner,transferRace,PageState.PUBLISHED),
                    () -> service.transferOwnership(owner,transferRace,adminId),null);
            PageEntity transferred = tx.execute(s -> pages.findAnyById(transferRace).orElseThrow());
            assertThat(transferred.getOwnerUserId()).isEqualTo(adminId);
            assertThat(transferred.getState()).isEqualTo(PageState.PUBLISHED);

            // Deletion after a staff decision preserves existing historical badge policy, without rollback
            // of the committed decision from a stale full-entity save.
            UUID deletedRequest = tx.execute(s -> service.requestVerification(owner,deleteRace,evidence).id());
            race(tx,jdbc, () -> service.decideVerification(staffOne,deletedRequest,true,null),
                    () -> service.delete(admin,deleteRace),null);
            PageEntity deleted = tx.execute(s -> pages.findAnyById(deleteRace).orElseThrow());
            assertThat(deleted.isDeleted()).isTrue();
            assertThat(deleted.isVerified()).isTrue();

            // An outsider cannot lock a draft page. With the legitimate admin row lock held, their
            // request still receives normal 404 without waiting on a row they cannot manage.
            var executor = Executors.newFixedThreadPool(2);
            var held = new CountDownLatch(1);
            var release = new CountDownLatch(1);
            try {
                Future<?> holder = executor.submit(() -> tx.executeWithoutResult(s -> {
                    assertThat(pages.lockAdminPage(privacy,ownerId)).containsExactly(privacy);
                    held.countDown();
                    await(release);
                }));
                assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
                Future<?> outsider = executor.submit(() -> tx.executeWithoutResult(s ->
                        service.setState(principal(outsiderId),privacy,PageState.PUBLISHED)));
                assertFailed(outsider,ErrorCode.PAGE_NOT_FOUND,5);
                release.countDown();
                holder.get(20,TimeUnit.SECONDS);
                assertThat(tx.<PageState>execute(s -> pages.findAnyById(privacy).orElseThrow().getState())).isEqualTo(PageState.DRAFT);
                // A public page remains visible but not writable: preserve the ordinary 403 distinction.
                assertThatThrownBy(() -> tx.execute(s -> service.setState(principal(outsiderId),state,PageState.UNPUBLISHED)))
                        .isInstanceOfSatisfying(NexoraException.class,n -> assertThat(n.code()).isEqualTo(ErrorCode.FORBIDDEN));
            } finally {
                release.countDown();
                executor.shutdownNow();
            }
        } finally {
            ids.forEach(id -> jdbc.update("DELETE FROM pages_page WHERE id=?",id));
            jdbc.update("DELETE FROM identity_user_role WHERE user_id=?",adminId);
            jdbc.update("DELETE FROM identity_user WHERE id=?",adminId);
        }
    }

    private static void race(TransactionTemplate tx, JdbcTemplate jdbc, Runnable first, Runnable second,
                             ErrorCode secondError) throws Exception {
        var executor = Executors.newFixedThreadPool(2);
        var held = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var started = new CountDownLatch(1);
        var secondPid = new AtomicInteger();
        try {
            Future<?> a = executor.submit(() -> tx.executeWithoutResult(s -> {
                first.run();
                held.countDown();
                await(release);
            }));
            assertThat(held.await(20,TimeUnit.SECONDS)).isTrue();
            Future<?> b = executor.submit(() -> tx.executeWithoutResult(s -> {
                secondPid.set(jdbc.queryForObject("SELECT pg_backend_pid()",Integer.class));
                started.countDown();
                second.run();
            }));
            assertThat(started.await(20,TimeUnit.SECONDS)).isTrue();
            long deadline = System.nanoTime()+TimeUnit.SECONDS.toNanos(10);
            boolean waiting = false;
            while (System.nanoTime()<deadline && !b.isDone()) {
                if (jdbc.queryForList("SELECT wait_event_type FROM pg_stat_activity WHERE pid=?",String.class,secondPid.get())
                        .contains("Lock")) {
                    waiting = true;
                    break;
                }
                Thread.sleep(25);
            }
            assertThat(waiting).as("competing PostgreSQL connection waits on the page row lock").isTrue();
            release.countDown();
            a.get(20,TimeUnit.SECONDS);
            if (secondError==null) b.get(20,TimeUnit.SECONDS);
            else assertFailed(b,secondError,20);
        } finally {
            release.countDown();
            executor.shutdownNow();
        }
    }
    private static void assertFailed(Future<?> future, ErrorCode code, int seconds) {
        assertThatThrownBy(() -> future.get(seconds,TimeUnit.SECONDS))
                .isInstanceOfSatisfying(ExecutionException.class,e -> assertThat(e.getCause())
                        .isInstanceOfSatisfying(NexoraException.class,n -> assertThat(n.code()).isEqualTo(code)));
    }
    private static void await(CountDownLatch latch) {
        try {
            if (!latch.await(20,TimeUnit.SECONDS)) throw new AssertionError("fixture timed out");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new AssertionError(e);
        }
    }
    private static NexoraPrincipal principal(UUID userId) {
        return new NexoraPrincipal(userId,UUID.randomUUID(),Set.of(),Set.of(),NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T1,NexoraPrincipal.AgeBand.ADULT_18_PLUS,Set.of("pwd"),null,null,"en","IN");
    }
}
