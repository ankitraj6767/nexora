package com.nexora.users.web;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.RolePermissions;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.AuthorizationInterceptor;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.NexoraPrincipal.AccountState;
import com.nexora.platform.security.Role;
import com.nexora.testing.InMemoryObjectStorage;
import com.nexora.testing.PropertiesFixture;
import com.nexora.users.api.AccountSecurity;
import com.nexora.users.domain.AccountLifecycleService;
import com.nexora.users.domain.AccountLifecycleService.OpenDeletionPhase;
import com.nexora.users.domain.DataRequestEntity;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.ExportPartStore;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.BeanFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.method.HandlerMethod;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

class OwnDeletionStatusRouteTest {

    private static final Instant NOW = Instant.parse("2026-09-18T10:00:00Z");
    private static final UUID OWNER = UUID.fromString("00000000-0000-4000-8000-000000000001");
    private static final UUID OTHER = UUID.fromString("00000000-0000-4000-8000-000000000002");

    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private final DataRequestRepository requests = mock(DataRequestRepository.class);
    private final AccountDirectory accounts = mock(AccountDirectory.class);
    private final AccountSecurity security = mock(AccountSecurity.class);
    private final DomainEventPublisher events = mock(DomainEventPublisher.class);
    private final AccountLifecycleController controller = new AccountLifecycleController(
            new AccountLifecycleService(requests, accounts, security, new InMemoryObjectStorage(),
                    PropertiesFixture.defaults(), clock, mock(RateLimiter.class), mock(ExportPartStore.class), events));
    private final AuthorizationInterceptor interceptor =
            new AuthorizationInterceptor(mock(BeanFactory.class), clock, new SimpleMeterRegistry());

    @AfterEach
    void clearPrincipal() {
        CurrentPrincipal.clear();
    }

    @Test
    void exactOwnPendingRequestUsesExistingPermissionsAndRemainsCancellable() throws Exception {
        var row = deletion(OWNER);
        authoritative(OWNER, AccountState.DELETION_PENDING);
        returns(OWNER, row);

        var response = read(principal(OWNER, AccountState.DELETION_PENDING, true));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getHeaders().getCacheControl()).contains("no-store", "private");
        var body = response.getBody();
        assertThat(body.state()).isEqualTo(AccountLifecycleController.DeletionLookup.OPEN);
        assertThat(body.request().requestId()).isEqualTo(row.getId());
        assertThat(body.request().phase()).isEqualTo(OpenDeletionPhase.VERIFIED);
        assertThat(body.request().effectiveAt()).isEqualTo(NOW.plus(DataRequestEntity.DELETION_GRACE));
        assertThat(body.request().cancellable()).isTrue();
        verifyReadOnly(OWNER);
    }

    @Test
    void deletionInProgressIsOpenButNotCancellable() throws Exception {
        var row = deletion(OWNER);
        row.markInProgress(NOW);
        authoritative(OWNER, AccountState.DELETION_PENDING);
        returns(OWNER, row);

        var body = read(principal(OWNER, AccountState.DELETION_PENDING, true)).getBody();

        assertThat(body.state()).isEqualTo(AccountLifecycleController.DeletionLookup.OPEN);
        assertThat(body.request().phase()).isEqualTo(OpenDeletionPhase.IN_PROGRESS);
        assertThat(body.request().cancellable()).isFalse();
        verifyReadOnly(OWNER);
    }

    @Test
    void pendingDeletionCancellationUsesLockedCurrentRow() {
        var row = deletion(OWNER);
        when(requests.findOpenDeletionForUpdate(OWNER)).thenReturn(Optional.of(row));
        CurrentPrincipal.set(principal(OWNER, AccountState.DELETION_PENDING, true));

        controller.cancelDeletion();

        assertThat(row.getStatus()).isEqualTo(DataRequestEntity.Status.CANCELLED);
        verify(requests).findOpenDeletionForUpdate(OWNER);
        verify(requests).save(row);
        verifyNoMoreInteractions(requests);
        verify(accounts).transitionState(OWNER, AccountState.ACTIVE, "deletion cancelled by owner", NOW);
        verifyNoMoreInteractions(accounts);
    }

    @Test
    void workerClaimOrStaffRerunCannotBeCancelledOrReactivateAccount() {
        var row = deletion(OWNER);
        row.markInProgress(NOW);
        when(requests.findOpenDeletionForUpdate(OWNER)).thenReturn(Optional.of(row));
        CurrentPrincipal.set(principal(OWNER, AccountState.DELETION_PENDING, true));

        assertThatThrownBy(controller::cancelDeletion)
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.GONE));

        row.resetForRerun();
        assertThat(row.getStatus()).isEqualTo(DataRequestEntity.Status.VERIFIED);
        assertThat(row.getStartedAt()).isEqualTo(NOW);
        assertThat(row.isCancellable()).isFalse();
        assertThatThrownBy(controller::cancelDeletion)
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.GONE));

        verify(requests, times(2)).findOpenDeletionForUpdate(OWNER);
        verifyNoMoreInteractions(requests);
        verifyNoInteractions(accounts, security, events);
    }

    @Test
    void affirmativeNoneForSeparateActorDoesNotReadOtherAccountOrCappedHistory() throws Exception {
        authoritative(OTHER, AccountState.ACTIVE);
        returns(OWNER, deletion(OWNER));
        returns(OTHER);

        var response = read(principal(OTHER, AccountState.ACTIVE, true));

        assertThat(response.getHeaders().getCacheControl()).contains("no-store", "private");
        assertThat(response.getBody().state()).isEqualTo(AccountLifecycleController.DeletionLookup.NONE);
        assertThat(response.getBody().request()).isNull();
        verifyReadOnly(OTHER);
    }

    @Test
    void missingLedgerDuringPendingAccountStateIsNotAffirmativeNone() {
        authoritative(OWNER, AccountState.DELETION_PENDING);
        returns(OWNER);
        assertThatThrownBy(() -> read(principal(OWNER, AccountState.ACTIVE, true)))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
        verifyReadOnly(OWNER);
    }

    @Test
    void inconsistentMultipleOpenRowsDoNotIdentifyAnArbitraryRequest() {
        authoritative(OWNER, AccountState.DELETION_PENDING);
        returns(OWNER, deletion(OWNER), deletion(OWNER));
        assertThatThrownBy(() -> read(principal(OWNER, AccountState.DELETION_PENDING, true)))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
        verifyReadOnly(OWNER);
    }

    @Test
    void inconsistentOwnershipReturnedByTheStoreDoesNotReachTheResponse() {
        authoritative(OWNER, AccountState.ACTIVE);
        returns(OWNER, deletion(OTHER));
        assertThatThrownBy(() -> read(principal(OWNER, AccountState.ACTIVE, true)))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE));
        verifyReadOnly(OWNER);
    }

    @Test
    void cachedPendingPrincipalDoesNotOverrideCommittedActiveNoOpenSnapshot() throws Exception {
        authoritative(OWNER, AccountState.ACTIVE);
        returns(OWNER);

        var body = read(principal(OWNER, AccountState.DELETION_PENDING, true)).getBody();

        assertThat(body.state()).isEqualTo(AccountLifecycleController.DeletionLookup.NONE);
        assertThat(body.request()).isNull();
        verifyReadOnly(OWNER);
    }

    @Test
    void aCommittedDeletedAccountIsNeutralEvenIfTheRequestPrincipalWasPreviouslyActive() {
        authoritative(OWNER, AccountState.DELETED);
        assertThatThrownBy(() -> read(principal(OWNER, AccountState.ACTIVE, true)))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.SESSION_REVOKED));
        verify(accounts).findById(OWNER);
        verifyNoMoreInteractions(accounts);
        verifyNoInteractions(requests, security, events);
    }

    @Test
    void aMissingCommittedAccountIsIndistinguishableFromRevocation() {
        when(accounts.findById(OWNER)).thenReturn(Optional.empty());
        assertThatThrownBy(() -> read(principal(OWNER, AccountState.ACTIVE, true)))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.SESSION_REVOKED));
        verify(accounts).findById(OWNER);
        verifyNoMoreInteractions(accounts);
        verifyNoInteractions(requests, security, events);
    }

    @Test
    void unauthenticatedUnentitledAndDeletedPrincipalsCannotRead() {
        assertThatThrownBy(() -> read(NexoraPrincipal.anonymous()))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.UNAUTHENTICATED));
        assertThatThrownBy(() -> read(principal(OWNER, AccountState.ACTIVE, false)))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));
        assertThatThrownBy(() -> read(principal(OWNER, AccountState.DELETED, true)))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.SESSION_REVOKED));
        verifyNoInteractions(requests, accounts, security, events);
    }

    private ResponseEntity<AccountLifecycleController.OwnDeletionStatusResponse> read(
            NexoraPrincipal principal) throws Exception {
        CurrentPrincipal.set(principal);
        var method = AccountLifecycleController.class.getMethod("ownDeletionStatus");
        var request = new MockHttpServletRequest("GET", "/api/v1/users/me/deletion-status");
        assertThat(interceptor.preHandle(request, new MockHttpServletResponse(),
                new HandlerMethod(controller, method))).isTrue();
        return controller.ownDeletionStatus();
    }

    private void returns(UUID owner, DataRequestEntity... rows) {
        when(requests.findOpenDeletions(eq(owner), argThat(limit -> limit.isLimited() && limit.max() == 2)))
                .thenReturn(List.of(rows));
    }

    private void authoritative(UUID owner, AccountState state) {
        when(accounts.findById(owner)).thenReturn(Optional.of(new AccountDirectory.Account(owner,
                "synthetic-owner", "Synthetic fixture", state, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                "en", "Asia/Kolkata", "IN", "IN", false, false)));
    }

    private void verifyReadOnly(UUID owner) {
        verify(accounts).findById(owner);
        verifyNoMoreInteractions(accounts);
        verify(requests).findOpenDeletions(eq(owner), argThat(limit -> limit.isLimited() && limit.max() == 2));
        verifyNoMoreInteractions(requests);
        verifyNoInteractions(security, events);
    }

    private static DataRequestEntity deletion(UUID owner) {
        return DataRequestEntity.deletion(UUID.randomUUID(), owner, NOW);
    }

    private static NexoraPrincipal principal(UUID owner, AccountState state, boolean entitled) {
        var roles = Set.of(Role.USER);
        return new NexoraPrincipal(owner, UUID.randomUUID(), roles, entitled ? RolePermissions.expand(roles) : Set.of(),
                state, NexoraPrincipal.TrustLevel.T0, NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("pwd"), null, null, "en", "IN");
    }
}
