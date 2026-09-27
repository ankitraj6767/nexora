package com.nexora.auth.domain;

import com.nexora.auth.api.SecurityEvents;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.IdentityEvents;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.event.DomainEvent;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The service around identity's handle rules: metering, and what is announced after a change.
 */
class HandleChangeServiceTest {

    private static final Instant NOW = Instant.parse("2026-03-01T10:00:00Z");

    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final RateLimiter rateLimiter = Mockito.mock(RateLimiter.class);
    private final DomainEventPublisher events = Mockito.mock(DomainEventPublisher.class);
    private final HandleChangeService service = new HandleChangeService(accounts, rateLimiter, events,
            Clock.fixed(NOW, ZoneOffset.UTC));
    private final UUID userId = UUID.randomUUID();
    private final NexoraPrincipal actor = new NexoraPrincipal(
            userId, UUID.randomUUID(), java.util.Set.of(), java.util.Set.of(),
            NexoraPrincipal.AccountState.ACTIVE,
            NexoraPrincipal.TrustLevel.T2,
            NexoraPrincipal.AgeBand.ADULT_18_PLUS,
            java.util.Set.of("password"),
            null, null, "en", null);

    private AccountDirectory.Account account(String handle) {
        return new AccountDirectory.Account(userId, handle, "Name", NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, "en-IN", "Asia/Kolkata", "IN", "IN", false, false);
    }

    @Test
    @DisplayName("every attempt is metered before identity is asked, so failures are not free probes")
    void metersBeforeChanging() {
        when(accounts.changeHandle(eq(userId), eq("new_name"), any()))
                .thenReturn(new AccountDirectory.HandleChange(account("new_name"), "old_name", NOW.plusSeconds(60)));

        service.change(actor, "new_name");

        InOrder order = Mockito.inOrder(rateLimiter, accounts);
        order.verify(rateLimiter).consumeOrThrow(eq(RateLimitPolicy.HANDLE_CHANGE), anyString());
        order.verify(accounts).changeHandle(eq(userId), eq("new_name"), eq(NOW));
    }

    @Test
    @DisplayName("a refused change raises no event at all")
    void refusedChangeAnnouncesNothing() {
        when(accounts.changeHandle(any(), any(), any()))
                .thenThrow(NexoraException.conflict(ErrorCode.HANDLE_TAKEN));

        assertThatThrownBy(() -> service.change(actor, "taken_name"))
                .isInstanceOf(NexoraException.class);
        verify(events, never()).publish(any());
    }

    @Test
    @DisplayName("a change raises the security alert and the id-only HandleChanged that search consumes")
    void announcesTheChange() {
        when(accounts.changeHandle(eq(userId), eq("new_name"), any()))
                .thenReturn(new AccountDirectory.HandleChange(account("new_name"), "old_name", NOW.plusSeconds(60)));

        HandleChangeService.Changed changed = service.change(actor, "new_name");

        assertThat(changed.handle()).isEqualTo("new_name");
        assertThat(changed.previousHandle()).isEqualTo("old_name");
        ArgumentCaptor<DomainEvent> published = ArgumentCaptor.forClass(DomainEvent.class);
        verify(events, times(2)).publish(published.capture());
        List<DomainEvent> all = published.getAllValues();
        assertThat(all).anySatisfy(event -> {
            assertThat(event).isInstanceOf(SecurityEvents.AccountSecurityChanged.class);
            assertThat(((SecurityEvents.AccountSecurityChanged) event).kind())
                    .isEqualTo(SecurityEvents.Kind.HANDLE_CHANGED);
        });
        assertThat(all).anySatisfy(event -> {
            assertThat(event).isInstanceOf(IdentityEvents.HandleChanged.class);
            assertThat(event.aggregateId()).isEqualTo(userId);
            assertThat(event.eventType()).isEqualTo(IdentityEvents.HandleChanged.TYPE);
        });
    }

    @Test
    @DisplayName("availability is metered on its own budget and reports the cooldown alongside")
    void availabilityCarriesTheCooldown() {
        when(accounts.checkHandleFor(userId, " Wanted "))
                .thenReturn(AccountDirectory.HandleAvailability.free());
        when(accounts.nextHandleChangeAt(userId, NOW)).thenReturn(Optional.of(NOW.plusSeconds(3600)));

        HandleChangeService.Availability availability = service.availability(actor, " Wanted ");

        verify(rateLimiter).consumeOrThrow(eq(RateLimitPolicy.HANDLE_AVAILABILITY), anyString());
        verify(rateLimiter, never()).consumeOrThrow(eq(RateLimitPolicy.HANDLE_CHANGE), anyString());
        assertThat(availability.handle()).isEqualTo("wanted");
        assertThat(availability.nextChangeAt()).isEqualTo(NOW.plusSeconds(3600));
    }
}
