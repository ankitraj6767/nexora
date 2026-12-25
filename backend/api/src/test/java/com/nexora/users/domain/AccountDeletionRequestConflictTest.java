package com.nexora.users.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.testing.InMemoryObjectStorage;
import com.nexora.testing.PropertiesFixture;
import com.nexora.users.api.AccountSecurity;
import com.nexora.users.infrastructure.DataRequestAdminStore;
import com.nexora.users.infrastructure.DataRequestRepository;
import com.nexora.users.infrastructure.ExportPartStore;
import org.hibernate.exception.ConstraintViolationException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;

import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

@DisplayName("account deletion request uniqueness")
class AccountDeletionRequestConflictTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");

    private final UUID owner = UUID.randomUUID();
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
    private final DataRequestRepository requests = mock(DataRequestRepository.class);
    private final AccountDirectory accounts = mock(AccountDirectory.class);
    private final AccountSecurity security = mock(AccountSecurity.class);
    private final DomainEventPublisher events = mock(DomainEventPublisher.class);
    private final AccountLifecycleService lifecycle = new AccountLifecycleService(
            requests, accounts, security, new InMemoryObjectStorage(), PropertiesFixture.defaults(),
            clock, mock(RateLimiter.class), mock(ExportPartStore.class), events);
    private final NexoraPrincipal actor = new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(Role.USER),
            Set.of(), NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
            NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", "IN");

    private void eligibleOwner() {
        when(security.confirmsPassword(owner, "fixture-password")).thenReturn(true);
        when(requests.findOpenDeletion(owner)).thenReturn(Optional.empty());
        when(accounts.findById(owner)).thenReturn(Optional.of(new AccountDirectory.Account(owner,
                "synthetic-owner", "Synthetic owner", NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en", "Asia/Kolkata", "IN", "IN", false, false)));
    }

    private static DataIntegrityViolationException constraint(String name) {
        return new DataIntegrityViolationException("fixture",
                new ConstraintViolationException("fixture", new SQLException("fixture", "23505"), name));
    }

    @Test
    void concurrentDuplicateReturnsConflictBeforeAnyAccountOrSessionMutation() {
        eligibleOwner();
        when(requests.saveAndFlush(any(DataRequestEntity.class)))
                .thenThrow(constraint(DataRequestRepository.OPEN_DELETION_INDEX));

        assertThatThrownBy(() -> lifecycle.requestDeletion(actor, "fixture-password", null))
                .isInstanceOfSatisfying(NexoraException.class,
                        failure -> assertThat(failure.code()).isEqualTo(ErrorCode.CONFLICT));

        verify(accounts).findById(owner);
        verifyNoMoreInteractions(accounts);
        verify(security).confirmsPassword(owner, "fixture-password");
        verifyNoMoreInteractions(security);
        verifyNoInteractions(events);
    }

    @Test
    void unrelatedConstraintFailureIsNotMisreportedAsAnOpenDeletion() {
        eligibleOwner();
        var unrelated = constraint("privacy_data_request_pkey");
        when(requests.saveAndFlush(any(DataRequestEntity.class))).thenThrow(unrelated);

        assertThatThrownBy(() -> lifecycle.requestDeletion(actor, "fixture-password", null))
                .isSameAs(unrelated);
        verifyNoInteractions(events);
    }

    @Test
    void staffRerunCannotCreateAnotherOpenDeletionOrWriteAnUntrueAuditReceipt() {
        var row = DataRequestEntity.deletion(UUID.randomUUID(), owner, NOW);
        row.markFailed("synthetic failure");
        when(requests.findByIdForUpdate(row.getId())).thenReturn(Optional.of(row));
        when(requests.saveAndFlush(row)).thenThrow(constraint(DataRequestRepository.OPEN_DELETION_INDEX));
        var audit = mock(AuditRecorder.class);
        var admin = new DataRequestAdminService(requests, mock(DataRequestAdminStore.class),
                audit, mock(SignedCursor.class), clock);

        assertThatThrownBy(() -> admin.rerun(actor, row.getId(), "synthetic rerun"))
                .isInstanceOfSatisfying(NexoraException.class,
                        failure -> assertThat(failure.code()).isEqualTo(ErrorCode.CONFLICT));
        verifyNoInteractions(audit);
    }
}
