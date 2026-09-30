package com.nexora.platform.persistence.routing;

import com.nexora.platform.persistence.routing.ReadRoutingPolicy.ReplicaStatus;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.SmartLifecycle;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Clock;
import java.time.Duration;
import java.util.Objects;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Measures the replica's replay lag and says whether reads may use it.
 *
 * <h2>The measurement</h2>
 * {@code now() - pg_last_xact_replay_timestamp()} is the textbook figure and is wrong on a quiet primary: with no
 * new transactions to replay, the last replayed one keeps getting older and an idle, fully caught-up replica
 * appears to fall further and further behind. So lag is zero when everything received has been replayed
 * ({@code pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn()}), and the timestamp difference otherwise. A server
 * that is not in recovery (a misconfigured URL pointing at the primary) reports zero, which is true.
 *
 * <h2>What counts as unavailable</h2>
 * A failed probe, a connection refusal reported by the router, and a measurement older than three intervals. The
 * last one matters: a monitor that has silently stopped must not leave the router trusting its final answer for
 * ever. Until the first probe completes, the replica is unavailable — reads start on the primary.
 *
 * <p>Runs on its own single daemon thread rather than the shared scheduler, so a slow probe against a struggling
 * replica cannot delay the application's scheduled jobs, and so the monitor does not depend on whichever
 * deployable enabled scheduling.
 */
public class ReplicaHealthMonitor implements SmartLifecycle {

    private static final Logger log = LoggerFactory.getLogger(ReplicaHealthMonitor.class);

    static final String LAG_QUERY = """
            SELECT CASE
                     WHEN NOT pg_is_in_recovery() THEN 0
                     WHEN pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn() THEN 0
                     ELSE EXTRACT(EPOCH FROM (clock_timestamp() - pg_last_xact_replay_timestamp()))
                   END
            """;

    private final DataSource replica;
    private final Clock clock;
    private final Duration interval;
    private final Duration maxLag;
    private final Duration staleAfter;

    /** Last probe. {@code lagSeconds} is NaN when the probe failed. */
    private volatile Measurement last;
    private volatile long refusedUntilMillis;
    private volatile ReplicaStatus reported;
    private volatile ScheduledExecutorService executor;

    record Measurement(long atMillis, double lagSeconds) {
    }

    // The constructor hands `this` to a gauge / Spring setters before returning. Nothing subclasses this class,
    // so no subclass field can be observed half-initialised; the class is not final only so Spring can proxy it.
    @SuppressWarnings("this-escape")
    public ReplicaHealthMonitor(DataSource replica, Clock clock, ReplicaRoutingProperties properties,
                                MeterRegistry meters) {
        this.replica = Objects.requireNonNull(replica);
        this.clock = Objects.requireNonNull(clock);
        this.interval = properties.lagCheckInterval();
        this.maxLag = properties.maxLag();
        this.staleAfter = properties.staleAfter();
        if (maxLag.compareTo(properties.pinWindow()) > 0) {
            log.warn("nexora.datasource.replica.max-lag ({}) exceeds pin-window ({}): a principal can outlive its "
                     + "pin while the replica still lacks its write. Keep max-lag <= pin-window.",
                    maxLag, properties.pinWindow());
        }
        if (meters != null) {
            Gauge.builder("nexora_db_replica_lag_seconds", this, m -> {
                        Measurement current = m.last;
                        return current == null ? Double.NaN : current.lagSeconds();
                    })
                    .description("Replica replay lag at the last probe; NaN when the probe failed")
                    .register(meters);
            Gauge.builder("nexora_db_replica_available", this, m -> m.status() == ReplicaStatus.HEALTHY ? 1 : 0)
                    .description("1 when read-only transactions may use the replica")
                    .register(meters);
        }
    }

    /** The replica's standing now. Cheap: reads two volatiles and the clock. */
    public ReplicaStatus status() {
        long now = clock.millis();
        if (now < refusedUntilMillis) {
            return ReplicaStatus.UNAVAILABLE;
        }
        Measurement current = last;
        if (current == null || Double.isNaN(current.lagSeconds())
            || now - current.atMillis() > staleAfter.toMillis()) {
            return ReplicaStatus.UNAVAILABLE;
        }
        return current.lagSeconds() * 1000.0 > maxLag.toMillis() ? ReplicaStatus.LAGGING : ReplicaStatus.HEALTHY;
    }

    /**
     * The router could not get a replica connection. Stop routing to it until the next successful probe after
     * one interval, rather than letting every read wait out the connection timeout.
     */
    public void reportConnectionFailure(Exception cause) {
        refusedUntilMillis = clock.millis() + interval.toMillis();
        last = new Measurement(clock.millis(), Double.NaN);
        transition(ReplicaStatus.UNAVAILABLE, cause);
    }

    /** One probe. Public for tests and for an operator's manual check. */
    public void probe() {
        try (Connection connection = replica.getConnection();
             Statement statement = connection.createStatement()) {
            statement.setQueryTimeout((int) Math.max(1, interval.toSeconds()));
            try (ResultSet rs = statement.executeQuery(LAG_QUERY)) {
                double lag = rs.next() ? rs.getDouble(1) : Double.NaN;
                if (rs.wasNull()) {
                    // In recovery, WAL outstanding, and nothing replayed yet: unknown, so not usable.
                    lag = Double.NaN;
                }
                last = new Measurement(clock.millis(), lag);
            }
            transition(status(), null);
        } catch (Exception e) {
            last = new Measurement(clock.millis(), Double.NaN);
            transition(ReplicaStatus.UNAVAILABLE, e);
        }
    }

    /** Logs on change only, so a long outage is one line, not one per probe. */
    private void transition(ReplicaStatus now, Exception cause) {
        ReplicaStatus before = reported;
        if (before == now) {
            return;
        }
        reported = now;
        Measurement current = last;
        if (now == ReplicaStatus.HEALTHY) {
            log.info("Read replica available (lag {}s); read-only transactions on request threads may use it",
                    current == null ? "?" : "%.3f".formatted(current.lagSeconds()));
        } else if (now == ReplicaStatus.LAGGING) {
            log.warn("Read replica lag {}s exceeds {}; all reads go to the primary until it catches up",
                    current == null ? "?" : "%.3f".formatted(current.lagSeconds()), maxLag);
        } else if (before == null) {
            // The first probe races the replica pool's first connection at startup; not yet available is not
            // an outage. Reads are on the primary either way.
            log.info("Read replica not yet available; reads use the primary until a probe succeeds. Cause: {}",
                    cause == null ? "no measurement yet" : cause.toString());
        } else {
            log.warn("Read replica unavailable; all reads go to the primary. Cause: {}",
                    cause == null ? "no recent measurement" : cause.toString());
        }
    }

    // ------------------------------------------------------------------ lifecycle

    @Override
    public void start() {
        ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(runnable -> {
            Thread thread = new Thread(runnable, "db-replica-monitor");
            thread.setDaemon(true);
            return thread;
        });
        scheduler.scheduleWithFixedDelay(this::probe, 0, interval.toMillis(), TimeUnit.MILLISECONDS);
        executor = scheduler;
    }

    @Override
    public void stop() {
        ScheduledExecutorService scheduler = executor;
        executor = null;
        if (scheduler != null) {
            scheduler.shutdownNow();
        }
    }

    @Override
    public boolean isRunning() {
        return executor != null;
    }
}
