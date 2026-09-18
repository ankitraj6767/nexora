package com.nexora.auth.domain;

import com.nexora.auth.infrastructure.SessionRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.security.api.LoginEventRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * "Your devices" and the sign-in history.
 *
 * <p>The most useful account-security control a person actually operates themselves. Everything here
 * exists so that a user who suspects something can see it and act on it without contacting support.
 *
 * <p>What is deliberately <em>not</em> exposed: full IP addresses and raw user-agent strings. Both would
 * make the screen more forensically complete and also make a compromised session a way to fingerprint the
 * owner's other devices. Platform, coarse version, approximate city and last-seen time answer the actual
 * question — "was that me?" — without that.
 */
@Service
public class SessionService {

    private static final Logger log = LoggerFactory.getLogger(SessionService.class);

    private final SessionRepository sessions;
    private final TokenIssuer tokenIssuer;
    private final LoginEventRecorder loginEvents;
    private final com.nexora.platform.event.DomainEventPublisher events;
    private final java.time.Clock clock;

    public SessionService(SessionRepository sessions,
                          TokenIssuer tokenIssuer,
                          LoginEventRecorder loginEvents,
                          com.nexora.platform.event.DomainEventPublisher events,
                          java.time.Clock clock) {
        this.sessions = sessions;
        this.tokenIssuer = tokenIssuer;
        this.loginEvents = loginEvents;
        this.events = events;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public List<SessionSummary> listOwn(NexoraPrincipal actor) {
        return sessions.findLiveByUserId(actor.userId()).stream()
                .map(session -> new SessionSummary(
                        session.getId(),
                        session.getPlatform(),
                        session.getAppVersion(),
                        session.getApproximateCity(),
                        session.getCreatedAt(),
                        session.getLastSeenAt(),
                        session.getId().equals(actor.sessionId()),
                        List.of(session.getAuthMethods())))
                .toList();
    }

    /** Recent sign-in attempts, successful and not. */
    @Transactional(readOnly = true)
    public List<LoginEventRecorder.Signin> recentSignins(NexoraPrincipal actor, int limit) {
        return loginEvents.recentSignins(actor.userId(), limit);
    }

    /**
     * Ends one session.
     *
     * <p>Scoped to the caller's own sessions by the {@code userId} predicate in the lookup, so a
     * guessed session id belonging to someone else produces a {@code 404} rather than revoking it.
     */
    @Transactional
    public void revokeOwn(NexoraPrincipal actor, UUID sessionId) {
        if (sessions.findLive(sessionId, actor.userId()).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        tokenIssuer.revokeSession(sessionId, actor.userId(), "USER_REVOKED");
        log.info("User {} revoked session {}", actor.userId(), sessionId);
    }

    /**
     * Ends every other session.
     *
     * <p>Keeps the current one, because the user is signed in on this device right now and ending it
     * would make the button feel like a mistake.
     *
     * @return how many were ended
     */
    @Transactional
    public int revokeAllOthers(NexoraPrincipal actor) {
        return revokeAllOthers(actor, true);
    }

    /**
     * Ends every other session, optionally without raising a security alert.
     *
     * <p>The overload exists for one caller: {@code ContactChangeService}, which ends the other sessions as a
     * <em>consequence</em> of changing the primary email address and raises its own, more informative alert for
     * the cause. Without this, one action produces two entries in the security tab — "your email address
     * changed" followed by "other devices were signed out" — where the second adds nothing and the pair reads
     * like two separate incidents to somebody scanning for a takeover.
     *
     * <p>Package-private, so the choice cannot be made from a controller. A route that wants the quiet version
     * is a route that wants to end somebody's sessions without telling them, which is never right.
     *
     * @param alert false only when the caller raises a better alert for the same action
     */
    @Transactional
    int revokeAllOthers(NexoraPrincipal actor, boolean alert) {
        int ended = tokenIssuer.revokeAllSessions(actor.userId(), actor.sessionId(), "USER_REVOKED_ALL");

        // Only when something was ended. "You signed out 0 other devices" is noise, and a category that
        // produces noise is a category people learn to ignore — which is expensive for a tab whose other
        // entries are takeover signals.
        //
        // Deliberately not raised by revokeOwn: ending one named session is a deliberate, narrow act performed
        // from the screen that lists it, and the person doing it is looking at the result.
        if (alert && ended > 0) {
            events.publish(com.nexora.auth.api.SecurityEvents.AccountSecurityChanged.of(
                    actor.userId(), com.nexora.auth.api.SecurityEvents.Kind.OTHER_SESSIONS_SIGNED_OUT,
                    ended, clock.instant()));
        }
        return ended;
    }

    /** Signs the current session out. */
    @Transactional
    public void signOut(NexoraPrincipal actor) {
        tokenIssuer.revokeSession(actor.sessionId(), actor.userId(), "SIGN_OUT");
        log.info("User {} signed out of session {}", actor.userId(), actor.sessionId());
    }

    /**
     * @param current  true for the session making this request, so the UI can label it
     * @param authMethods what this session used to authenticate, so a password-only session is visible
     *                    as such
     */
    public record SessionSummary(
            UUID sessionId,
            String platform,
            String appVersion,
            String approximateCity,
            Instant createdAt,
            Instant lastSeenAt,
            boolean current,
            List<String> authMethods
    ) {
    }
}
