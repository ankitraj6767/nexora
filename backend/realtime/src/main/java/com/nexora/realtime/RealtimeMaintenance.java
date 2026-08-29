package com.nexora.realtime;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.security.JwtService;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.PrincipalLoader;
import com.nexora.platform.security.SessionRevocationCheck;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * The gateway's three timers, and its shutdown.
 *
 * <h2>Why its own scheduler and not {@code @Scheduled}</h2>
 * {@code @EnableScheduling} is process-wide. This module depends on {@code nexora-api}, so enabling it would
 * also start the outbox drain, the search reconciler, the IP truncation worker and every retention reaper
 * inside the WebSocket pod — jobs that are supposed to run in exactly one place and that would then run in as
 * many places as there are gateway pods. A three-thread scheduler owned by this class turns on three timers
 * and nothing else.
 *
 * <h2>One sweep per timer, not one timer per connection</h2>
 * A pod holding ten thousand sockets would otherwise hold thirty thousand scheduled tasks, three per
 * connection, each with its own cancellation to get right on close. A sweep is one task that walks a snapshot
 * of the registry. The cost is that a deadline is enforced to within one sweep interval rather than exactly —
 * a socket that fails to authenticate is closed between five and six seconds in, not at five exactly. That
 * imprecision is acceptable for all three: the auth deadline bounds an attack, and being a second late does
 * not change what it bounds.
 */
@Component
public class RealtimeMaintenance {

    private static final Logger log = LoggerFactory.getLogger(RealtimeMaintenance.class);

    /**
     * How often the auth-deadline sweep runs.
     *
     * <p>One second, so the five-second deadline is enforced to within six. Not derived from the deadline
     * because the relationship is "often enough", not proportional.
     */
    private static final Duration AUTH_SWEEP_INTERVAL = Duration.ofSeconds(1);

    private final ConnectionRegistry registry;
    private final Frames frames;
    private final JwtService jwt;
    private final PrincipalLoader principals;
    private final SessionRevocationCheck revocations;
    private final Clock clock;
    private final NexoraProperties.Realtime config;

    private final Counter authTimeouts;
    private final Counter revoked;

    private final ScheduledExecutorService scheduler;

    public RealtimeMaintenance(ConnectionRegistry registry,
                               Frames frames,
                               JwtService jwt,
                               PrincipalLoader principals,
                               SessionRevocationCheck revocations,
                               Clock clock,
                               NexoraProperties properties,
                               MeterRegistry meters) {
        this.registry = registry;
        this.frames = frames;
        this.jwt = jwt;
        this.principals = principals;
        this.revocations = revocations;
        this.clock = clock;
        this.config = properties.realtime();
        this.authTimeouts = Counter.builder("nexora.realtime.auth.timeout")
                .description("Sockets closed for not authenticating inside the deadline")
                .register(meters);
        this.revoked = Counter.builder("nexora.realtime.session.revoked")
                .description("Sockets closed because their session stopped being valid")
                .register(meters);

        this.scheduler = Executors.newScheduledThreadPool(3, runnable -> {
            Thread thread = new Thread(runnable, "realtime-maintenance");
            // Daemon threads, so a failure to shut down cleanly cannot keep the JVM alive after the
            // container has stopped.
            thread.setDaemon(true);
            return thread;
        });

        start();
    }

    private void start() {
        scheduler.scheduleWithFixedDelay(guard(this::closeUnauthenticated),
                AUTH_SWEEP_INTERVAL.toMillis(), AUTH_SWEEP_INTERVAL.toMillis(), TimeUnit.MILLISECONDS);
        scheduler.scheduleWithFixedDelay(guard(this::ping),
                config.pingInterval().toMillis(), config.pingInterval().toMillis(),
                TimeUnit.MILLISECONDS);
        scheduler.scheduleWithFixedDelay(guard(this::recheckTokens),
                config.tokenRecheckInterval().toMillis(), config.tokenRecheckInterval().toMillis(),
                TimeUnit.MILLISECONDS);

        log.info("Realtime maintenance started: auth deadline {}, ping {}, token re-check {}",
                config.authDeadline(), config.pingInterval(), config.tokenRecheckInterval());
    }

    /**
     * Wraps a sweep so a thrown exception cannot silently stop it.
     *
     * <p>{@code scheduleWithFixedDelay} cancels the task on the first exception and reports nothing. A token
     * re-check that stopped running would leave every socket authenticated indefinitely — a security control
     * that had failed with no symptom at all, which is the worst way for one to fail.
     */
    private Runnable guard(Runnable sweep) {
        return () -> {
            try {
                sweep.run();
            } catch (Throwable t) {
                log.error("Realtime maintenance sweep failed; it will run again", t);
            }
        };
    }

    // ------------------------------------------------------------------ sweeps

    /** Closes sockets that never sent AUTH. See {@code NexoraProperties.Realtime#authDeadline}. */
    private void closeUnauthenticated() {
        Instant cutoff = clock.instant().minus(config.authDeadline());
        for (RealtimeConnection connection : registry.all()) {
            if (connection.isAuthenticated() || connection.connectedAt().isAfter(cutoff)) {
                continue;
            }
            authTimeouts.increment();
            connection.send(frames.error("UNAUTHENTICATED",
                    "AUTH was not received within " + config.authDeadline().toSeconds() + "s."));
            connection.close(Frames.UNAUTHENTICATED);
        }
    }

    /**
     * Sends a {@code PING} to every authenticated socket.
     *
     * <p>Server-initiated, in addition to the client's own {@code PING}. Both directions are needed and they
     * detect different things: the client's ping tells the server the client is alive (and refreshes presence),
     * while this one forces a write on the socket, which is how a connection that has been silently dropped by
     * a NAT or a load balancer gets discovered instead of sitting in the registry forever consuming a
     * connection slot from its owner's cap.
     */
    private void ping() {
        String frame = frames.data("PING", null, null);
        for (RealtimeConnection connection : registry.all()) {
            if (connection.isAuthenticated()) {
                connection.send(frame);
            }
        }
    }

    /**
     * Re-verifies every socket's token and reloads its principal.
     *
     * <p>The control that makes "sign out everywhere" mean something to a connection established hours ago.
     * Three things can have changed since authentication, and all three are checked:
     *
     * <ul>
     *   <li>the token has expired — a 15-minute access token on a socket open for an hour;</li>
     *   <li>the session has been revoked — a sign-out, a password change, or a refresh-token theft
     *       detection;</li>
     *   <li>the principal has changed — a suspension, or a withdrawn role. Reloading rather than merely
     *       validating is what makes a role change take effect, because roles are never in the token.</li>
     * </ul>
     *
     * <h2>An expired token closes the socket, and that is not a bug</h2>
     * A 15-minute access token means a socket is closed at least every 15 minutes, and the client reconnects
     * with a fresh one. That looks wasteful and is the correct behaviour: the alternative is a socket that
     * outlives its own credential, which is precisely the property that makes revocation meaningless. The close
     * carries {@code 4401} and clients reconnect with backoff, so the user-visible cost is nothing. A future
     * improvement is a {@code REAUTH} frame that swaps the token in place without dropping the connection —
     * that is a protocol change and belongs in {@code API_SPEC.md} first.
     */
    private void recheckTokens() {
        Instant now = clock.instant();
        for (RealtimeConnection connection : registry.all()) {
            if (!connection.isAuthenticated()) {
                continue;
            }

            String token = connection.accessToken();
            Optional<JwtService.TokenClaims> claims = jwt.verify(token);
            if (claims.isEmpty()) {
                closeRevoked(connection, "TOKEN_EXPIRED", "Reconnect with a fresh token.");
                continue;
            }
            if (revocations.isRevoked(claims.get().sessionId())) {
                closeRevoked(connection, "SESSION_REVOKED", "That session has ended.");
                continue;
            }
            Optional<NexoraPrincipal> reloaded =
                    principals.load(claims.get().userId(), claims.get().sessionId());
            if (reloaded.isEmpty()) {
                closeRevoked(connection, "SESSION_REVOKED", "That session has ended.");
                continue;
            }

            // Roles, permissions and account state as they are now, not as they were at AUTH.
            connection.refreshPrincipal(reloaded.get(), now);
        }
    }

    private void closeRevoked(RealtimeConnection connection, String code, String message) {
        revoked.increment();
        connection.send(frames.error(code, message));
        connection.close(Frames.UNAUTHENTICATED);
    }

    // ------------------------------------------------------------------ shutdown

    /**
     * The drain described in {@code docs/operations/DEPLOYMENT.md}: tell every client, then close with
     * {@code 1012}.
     *
     * <p>The explicit close is the whole point. Without it, every connected client discovers the loss by
     * timeout at roughly the same moment — thirty seconds after the pod stops answering — and they all
     * reconnect together, so a rolling deploy of three pods produces three synchronised reconnect storms
     * against progressively fewer healthy pods. Told explicitly, each client starts its own jittered backoff
     * immediately and from a different point.
     *
     * <p>{@code 1012} rather than a 4xxx code so that a client library which knows nothing about Nexora still
     * treats it as retryable.
     */
    @PreDestroy
    void shutdown() {
        scheduler.shutdownNow();

        int held = registry.size();
        if (held == 0) {
            return;
        }
        log.info("Shutting down: telling {} connection(s) to reconnect", held);

        String notice = frames.error("SERVER_RESTARTING", "Reconnect shortly.");
        for (RealtimeConnection connection : registry.all()) {
            connection.send(notice);
            connection.close(Frames.RESTARTING);
        }
        registry.logShape();
    }
}
