package com.nexora.auth.domain;

import com.nexora.auth.api.SecurityEvents;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.event.DomainEventPublisher;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;

/**
 * Changing one's handle.
 *
 * <h2>The rules live in identity</h2>
 * {@code identity} owns {@code identity_user.handle} and applies exactly the checks registration applies — format,
 * reserved list, exact and confusable collisions — plus the cooldown and the release hold. This service adds what a
 * user-facing change needs around them: a rate limit on availability probing, and the security alert.
 *
 * <h2>Why an alert</h2>
 * A handle is how other people find and trust an account. Changing it is one of the first things somebody who has
 * taken over an account does — the new name makes the takeover harder for the owner's contacts to notice — so the
 * owner is told through the same {@code SECURITY_ALERT} channel as a password or email change.
 *
 * <p>What does <em>not</em> change: mentions already written keep pointing at the account (they store its id, not
 * the text). Search rewrites the account's document when it consumes {@code identity.HandleChanged}, so the old
 * handle stops finding it; the old handle is not a redirect — {@code GET /users/{oldHandle}} answers 404 once
 * changed, and the handle is held for its previous owner for the release hold.
 *
 * <p>Change attempts are rate limited ({@link RateLimitPolicy#HANDLE_CHANGE}, 10 an hour) whether or not they
 * succeed, and audited by the route.
 */
@Service
public class HandleChangeService {

    private static final Logger log = LoggerFactory.getLogger(HandleChangeService.class);

    private final AccountDirectory accounts;
    private final RateLimiter rateLimiter;
    private final DomainEventPublisher events;
    private final Clock clock;

    public HandleChangeService(AccountDirectory accounts, RateLimiter rateLimiter, DomainEventPublisher events,
                               Clock clock) {
        this.accounts = accounts;
        this.rateLimiter = rateLimiter;
        this.events = events;
        this.clock = clock;
    }

    /**
     * Whether the caller could change to this handle now.
     *
     * <p>Metered per account on the same budget as the signup check, so the authenticated route is not a faster way
     * to enumerate handles than the anonymous one. Reserved and taken are reported identically, as at signup.
     */
    @Transactional(readOnly = true)
    public Availability availability(NexoraPrincipal actor, String handle) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.HANDLE_AVAILABILITY, RateLimiter.userKey(actor.userId()));
        AccountDirectory.HandleAvailability result = accounts.checkHandleFor(actor.userId(), handle);
        Instant next = accounts.nextHandleChangeAt(actor.userId(), clock.instant()).orElse(null);
        return new Availability(handle == null ? null : handle.strip().toLowerCase(java.util.Locale.ROOT),
                result.available(), result.reason(), result.suggestions(), next);
    }

    /** Changes the caller's handle and alerts them. */
    @Transactional
    public Changed change(NexoraPrincipal actor, String handle) {
        rateLimiter.consumeOrThrow(RateLimitPolicy.HANDLE_CHANGE, RateLimiter.userKey(actor.userId()));
        Instant now = clock.instant();
        AccountDirectory.HandleChange change = accounts.changeHandle(actor.userId(), handle, now);
        events.publish(SecurityEvents.AccountSecurityChanged.of(
                actor.userId(), SecurityEvents.Kind.HANDLE_CHANGED, now));
        // Ids only. Search re-reads the account and rewrites its people-search document.
        events.publish(com.nexora.identity.api.IdentityEvents.HandleChanged.of(actor.userId(), now));
        log.info("Handle changed for {}", actor.userId());
        return new Changed(change.account().userId(), change.account().handle(), change.previousHandle(),
                change.nextChangeAt());
    }

    /**
     * @param handle       normalised as it would be stored
     * @param reason       {@code TAKEN}, {@code INVALID}, {@code CURRENT} (already yours), or null when available
     * @param nextChangeAt when the caller may next change their handle; null when they may now. Availability and
     *                     the cooldown are independent — a free handle may still be out of reach until then
     */
    public record Availability(String handle, boolean available, String reason, List<String> suggestions,
                               Instant nextChangeAt) {
    }

    /** @param nextChangeAt when another change becomes possible */
    public record Changed(java.util.UUID userId, String handle, String previousHandle, Instant nextChangeAt) {
    }
}
