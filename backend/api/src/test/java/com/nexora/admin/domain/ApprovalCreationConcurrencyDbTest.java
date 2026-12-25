package com.nexora.admin.domain;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.admin.api.AdminAuditTrail;
import com.nexora.admin.infrastructure.ApprovalStore;
import com.nexora.identity.api.AccountAdministration;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.argThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

/** Actual PostgreSQL ledger rows: no account changes, role grants, bans, or external invitations. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("approval creation is atomic across console and invitation paths (PostgreSQL)")
class ApprovalCreationConcurrencyDbTest {
    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final String REASON = "Synthetic two-person approval creation";
    private static final String SCOPE = "ROLE_GRANT:TRUST_SAFETY_ADMIN";

    @Test
    void twoConsoleRequestsShareTheSameLockAndOnlyOneCanCreate() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            Future<ApprovalService.View> competing = f.tx.execute(status -> {
                var first = f.roleRequest(f.first, f.target);
                assertThat(first.status()).isEqualTo("PENDING");
                Future<ApprovalService.View> waiting = executor.submit(() ->
                        f.tx.execute(other -> f.roleRequest(f.second, f.target)));
                awaitAdvisoryWait();
                assertThat(waiting.isDone()).isFalse();
                return waiting;
            });
            assertConflict(competing);
            assertThat(f.active(SCOPE, f.target)).isEqualTo(1L);
            verify(f.audit).record(argThat(entry -> entry.actor().userId().equals(f.first.userId())
                    && entry.action().equals("admin.approval.requested")
                    && entry.subjectUserId().equals(f.target)
                    && entry.reason().equals(REASON)));
            verifyNoMoreInteractions(f.audit);
            verifyNoInteractions(f.adminUsers, f.adminAudit);
        }
    }

    @Test
    void consoleAndInvitationPathsUseExactlyTheSameTargetScope() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            Future<ApprovalService.View> competing = f.tx.execute(status -> {
                var invited = f.invitationRequest();
                assertThat(invited.requesterId()).isEqualTo(f.first.userId());
                Future<ApprovalService.View> waiting = executor.submit(() ->
                        f.tx.execute(other -> f.roleRequest(f.second, f.target)));
                awaitAdvisoryWait();
                return waiting;
            });
            assertConflict(competing);
            assertThat(f.active(SCOPE, f.target)).isEqualTo(1L);
            verify(f.audit).record(argThat(entry -> entry.actor().userId().equals(f.target)
                    && entry.after().get("requestedBy").equals(f.first.userId().toString())
                    && entry.subjectUserId().equals(f.target)));
            verifyNoMoreInteractions(f.audit);
            verifyNoInteractions(f.adminUsers, f.adminAudit);
        }
    }

    @Test
    void invitationCannotRacePastConsoleRequestInTheOppositeOrder() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newSingleThreadExecutor()) {
            Future<ApprovalService.View> competing = f.tx.execute(status -> {
                f.roleRequest(f.first, f.target);
                Future<ApprovalService.View> waiting = executor.submit(() ->
                        f.tx.execute(other -> f.invitationRequest()));
                awaitAdvisoryWait();
                return waiting;
            });
            assertConflict(competing);
            assertThat(f.active(SCOPE, f.target)).isEqualTo(1L);
            verify(f.audit).record(argThat(entry -> entry.actor().userId().equals(f.first.userId())));
            verifyNoMoreInteractions(f.audit);
            verifyNoInteractions(f.adminUsers, f.adminAudit);
        }
    }

    @Test
    void differentTargetOrScopeCanCreateAndExpiredHistoryDoesNotBlock() throws Exception {
        try (var f = new Fixture(); var executor = Executors.newFixedThreadPool(2)) {
            f.tx.executeWithoutResult(status -> {
                f.roleRequest(f.first, f.target);
                var otherTarget = executor.submit(() ->
                        f.tx.execute(other -> f.roleRequest(f.second, f.otherTarget)));
                var otherScope = executor.submit(() ->
                        f.tx.execute(other -> f.service.requestBan(f.second, f.target, REASON)));
                try {
                    assertThat(otherTarget.get(10, TimeUnit.SECONDS).targetUserId()).isEqualTo(f.otherTarget);
                    assertThat(otherScope.get(10, TimeUnit.SECONDS).scope()).isEqualTo("ACCOUNT_BAN");
                } catch (Exception e) {
                    throw new AssertionError(e);
                }
            });
            assertThat(f.active(SCOPE, f.target)).isEqualTo(1L);
            assertThat(f.active(SCOPE, f.otherTarget)).isEqualTo(1L);
            assertThat(f.active("ACCOUNT_BAN", f.target)).isEqualTo(1L);
            // A historical expired PENDING row is already out of the existing live-approval predicate.
            ThrowawayPostgres.jdbc().update("""
                    UPDATE security_approval SET expires_at=? WHERE target_user_id=? AND scope=?
                    """, java.sql.Timestamp.from(NOW.minusSeconds(1)), f.target, SCOPE);
            var newRequest = f.tx.execute(status -> f.roleRequest(f.first, f.target));
            assertThat(newRequest.status()).isEqualTo("PENDING");
            assertThat(f.active(SCOPE, f.target)).isEqualTo(1L);
            assertThat(ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM security_approval WHERE target_user_id=? AND scope=?
                    """, Long.class, f.target, SCOPE)).isEqualTo(2L);
            verifyNoInteractions(f.adminUsers, f.adminAudit);
        }
    }

    private static void assertConflict(Future<?> result) {
        assertThatThrownBy(() -> result.get(10, TimeUnit.SECONDS))
                .isInstanceOf(ExecutionException.class)
                .hasCauseInstanceOf(NexoraException.class)
                .satisfies(error -> assertThat(((NexoraException) error.getCause()).code())
                        .isEqualTo(ErrorCode.CONFLICT));
    }

    private static void awaitAdvisoryWait() {
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (System.nanoTime() < until) {
            // PostgreSQL caches activity statistics within the observing transaction. Refresh the
            // observation before each poll so a waiter that arrives after the first poll is visible.
            ThrowawayPostgres.jdbc().execute("SELECT pg_stat_clear_snapshot()");
            Long waiting = ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM pg_stat_activity
                    WHERE pid <> pg_backend_pid() AND wait_event_type='Lock' AND wait_event='advisory'
                      AND query LIKE '%pg_advisory_xact_lock%'
                    """, Long.class);
            if (waiting != null && waiting > 0) {
                return;
            }
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new AssertionError(e);
            }
        }
        throw new AssertionError("Competing request never waited for the canonical target/scope lock");
    }

    private static NexoraPrincipal principal(UUID id, Role role, Set<String> permissions) {
        return new NexoraPrincipal(id, UUID.randomUUID(), Set.of(role), permissions,
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd", "webauthn"),
                NOW, null, "en", "IN");
    }

    private static final class Fixture implements AutoCloseable {
        private final UUID target = UUID.randomUUID();
        private final UUID otherTarget = UUID.randomUUID();
        private final NexoraPrincipal first = principal(UUID.randomUUID(), Role.ADMIN,
                Set.of(Permission.ADMIN_ROLE_GRANT, Permission.ADMIN_USER_STATE_WRITE));
        private final NexoraPrincipal second = principal(UUID.randomUUID(), Role.ADMIN,
                Set.of(Permission.ADMIN_ROLE_GRANT, Permission.ADMIN_USER_STATE_WRITE));
        private final NexoraPrincipal invitee = principal(target, Role.USER, Set.of());
        private final TransactionTemplate tx = new TransactionTemplate(ThrowawayPostgres.transactions());
        private final ApprovalStore store = new ApprovalStore(ThrowawayPostgres.jdbc());
        private final AuditRecorder audit = mock(AuditRecorder.class);
        private final AccountAdministration accounts = mock(AccountAdministration.class);
        private final AdminUserService adminUsers = mock(AdminUserService.class);
        private final AdminAuditTrail adminAudit = mock(AdminAuditTrail.class);
        private final ApprovalService service = new ApprovalService(store, accounts, adminUsers, adminAudit,
                audit, mock(SignedCursor.class), new ObjectMapper(), CLOCK);

        Fixture() {
            when(accounts.adminView(target)).thenReturn(Optional.of(account(target)));
            when(accounts.adminView(otherTarget)).thenReturn(Optional.of(account(otherTarget)));
        }

        ApprovalService.View roleRequest(NexoraPrincipal actor, UUID user) {
            return service.requestRoleGrant(actor, user, Role.TRUST_SAFETY_ADMIN, null, REASON);
        }

        ApprovalService.View invitationRequest() {
            return service.requestRoleGrantForInvitation(first.userId(), invitee,
                    Role.TRUST_SAFETY_ADMIN, null, UUID.randomUUID(), REASON);
        }

        long active(String scope, UUID user) {
            Long count = ThrowawayPostgres.jdbc().queryForObject("""
                    SELECT count(*) FROM security_approval
                    WHERE target_user_id=? AND scope=? AND status='PENDING' AND expires_at>?
                    """, Long.class, user, scope, java.sql.Timestamp.from(NOW));
            return count == null ? 0L : count;
        }

        private static AccountAdministration.AdminAccount account(UUID id) {
            return new AccountAdministration.AdminAccount(id, "synthetic", "Synthetic",
                    NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                    "PERSONAL", "IN", "en", false, false, NOW, NOW);
        }

        @Override
        public void close() {
            ThrowawayPostgres.jdbc().update("DELETE FROM security_approval WHERE target_user_id IN (?, ?)",
                    target, otherTarget);
        }
    }
}
