package com.nexora.auth.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.auth.api.SecurityEvents;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.platform.security.signal.SecuritySignals;
import com.nexora.platform.security.signal.SignalType;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Turns every committed {@code auth.AccountSecurityChanged} into an {@code ACCOUNT_SECURITY_CHANGE} signal.
 *
 * <p>One handler rather than a call at each of the dozen publish sites, so a new kind of security change is covered
 * the moment it is published. Consumed from the outbox, so a change that rolled back never becomes a signal. The
 * signal scores 0 — a password change is not abuse — and exists as context: the sink looks for the takeover shape
 * (new device, then a credential change, then a contact change) across these rows.
 */
@Component
public class SecuritySignalRelay implements DomainEventHandler {

    private final ObjectProvider<SecuritySignals> signals;

    public SecuritySignalRelay(ObjectProvider<SecuritySignals> signals) {
        this.signals = signals;
    }

    @Override
    public Set<String> handles() {
        return Set.of(SecurityEvents.AccountSecurityChanged.TYPE);
    }

    @Override
    public void handle(OutboxEvent event, JsonNode payload) {
        SecuritySignals sink = signals.getIfAvailable();
        if (sink == null) {
            return;
        }
        String subject = payload.path("subjectUserId").asText(null);
        String kind = payload.path("kind").asText(null);
        if (subject == null || kind == null) {
            return;
        }
        UUID userId;
        try {
            userId = UUID.fromString(subject);
        } catch (IllegalArgumentException malformed) {
            return;
        }
        sink.record(SecuritySignals.Signal.about(SignalType.ACCOUNT_SECURITY_CHANGE, userId, 0.0,
                "auth-security-events", Map.of("kind", kind), "SECURITY_CHANGE:" + event.getId()));
    }
}
