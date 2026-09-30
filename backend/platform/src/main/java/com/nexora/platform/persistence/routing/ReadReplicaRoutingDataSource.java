package com.nexora.platform.persistence.routing;

import com.nexora.platform.persistence.routing.ReadRoutingPolicy.PinState;
import com.nexora.platform.persistence.routing.ReadRoutingPolicy.ReplicaStatus;
import com.nexora.platform.persistence.routing.RouteDecision.Reason;
import com.nexora.platform.persistence.routing.RouteDecision.Target;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.jdbc.datasource.lookup.AbstractRoutingDataSource;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.SQLException;
import java.time.Duration;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * Sends read-only transactions on request threads to the replica, and everything else to the primary.
 *
 * <h2>Must sit behind a {@code LazyConnectionDataSourceProxy}</h2>
 * The transaction manager opens a connection in {@code doBegin}, before it publishes the transaction's read-only
 * flag to {@link TransactionSynchronizationManager}. Asked at that moment, every transaction would look like a
 * write. The lazy proxy defers the real {@link #getConnection()} to the first statement, by which point the flag is
 * set. {@code ReadReplicaConfiguration} is the only place this class is constructed, and it always wraps it.
 *
 * <h2>Read-your-writes</h2>
 * When a connection goes to the primary for a non-read-only <em>transaction</em> on a request thread, a
 * synchronization is registered on that transaction. On commit it pins this request (every later read in it goes
 * to the primary) and pins the principal's keys in {@link PrimaryPinStore} for {@code pin-window}, which is what
 * carries the guarantee to the principal's next requests on any instance. A rollback pins nothing — nothing was
 * written. A primary connection used outside any transaction (auto-commit) cannot be told apart from a read, so it
 * pins this request only.
 *
 * <h2>A refused replica connection is not an error</h2>
 * The connection being acquired is for a read-only transaction, so the primary can always serve it. The failure
 * marks the replica unavailable in {@link ReplicaHealthMonitor} until its next probe, and the read proceeds on the
 * primary, counted as {@link Reason#REPLICA_FAILOVER}.
 */
public class ReadReplicaRoutingDataSource extends AbstractRoutingDataSource {

    private final DataSource primary;
    private final DataSource replica;
    private final ReplicaHealthMonitor health;
    private final PrimaryPinStore pins;
    private final Duration pinWindow;
    private final Map<Reason, Counter> routed;

    // The constructor hands `this` to a gauge / Spring setters before returning. Nothing subclasses this class,
    // so no subclass field can be observed half-initialised; the class is not final only so Spring can proxy it.
    @SuppressWarnings("this-escape")
    public ReadReplicaRoutingDataSource(DataSource primary, DataSource replica, ReplicaHealthMonitor health,
                                        PrimaryPinStore pins, Duration pinWindow, MeterRegistry meters) {
        this.primary = Objects.requireNonNull(primary);
        this.replica = Objects.requireNonNull(replica);
        this.health = Objects.requireNonNull(health);
        this.pins = Objects.requireNonNull(pins);
        this.pinWindow = Objects.requireNonNull(pinWindow);
        this.routed = counters(meters);
        setTargetDataSources(Map.of(Target.PRIMARY, primary, Target.REPLICA, replica));
        setDefaultTargetDataSource(primary);
        // An unknown key must never silently resolve to "whatever the default is" if that ever changes.
        setLenientFallback(false);
        afterPropertiesSet();
    }

    /** The decision for a connection acquired now, on this thread. Side-effect free apart from the pin lookup cache. */
    public RouteDecision route() {
        return ReadRoutingPolicy.decide(new ReadRoutingPolicy.Inputs() {
            @Override
            public boolean readOnlyTransaction() {
                return TransactionSynchronizationManager.isCurrentTransactionReadOnly();
            }

            @Override
            public boolean forcedPrimary() {
                return DatabaseRouting.isPrimaryForced();
            }

            @Override
            public boolean onRequestThread() {
                return RequestPinContext.onRequestThread();
            }

            @Override
            public boolean requestPinned() {
                return RequestPinContext.isPinned();
            }

            @Override
            public ReplicaStatus replicaStatus() {
                return health.status();
            }

            @Override
            public PinState principalPin() {
                return RequestPinContext.principalPin(pins::lookup);
            }
        });
    }

    @Override
    protected Object determineCurrentLookupKey() {
        // Only reached through getConnection(username, password), which HikariCP does not support; the override
        // below is the real path. Kept correct regardless.
        return route().target();
    }

    @Override
    public Connection getConnection() throws SQLException {
        RouteDecision decision = route();
        if (decision.isReplica()) {
            try {
                Connection connection = replica.getConnection();
                count(decision.reason());
                return connection;
            } catch (SQLException e) {
                health.reportConnectionFailure(e);
                count(Reason.REPLICA_FAILOVER);
                return primary.getConnection();
            }
        }
        Connection connection = primary.getConnection();
        count(decision.reason());
        if (decision.reason() == Reason.WRITE) {
            pinAfterWrite();
        }
        return connection;
    }

    private void pinAfterWrite() {
        if (!RequestPinContext.onRequestThread()) {
            return;
        }
        if (!TransactionSynchronizationManager.isActualTransactionActive()
            || !TransactionSynchronizationManager.isSynchronizationActive()) {
            RequestPinContext.markPinned();
            return;
        }
        // Once per transaction. getSynchronizations() is the current transaction's list only — a suspended outer
        // transaction's synchronizations are not in it — so a REQUIRES_NEW inner write registers its own.
        for (TransactionSynchronization existing : TransactionSynchronizationManager.getSynchronizations()) {
            if (existing instanceof PinOnCommit) {
                return;
            }
        }
        TransactionSynchronizationManager.registerSynchronization(new PinOnCommit());
    }

    /** Runs on the committing (request) thread, so the principal and the request attributes are still in scope. */
    private final class PinOnCommit implements TransactionSynchronization {

        @Override
        public void afterCommit() {
            RequestPinContext.markPinned();
            RequestPinContext.forgetLookup();
            List<String> keys = RequestPinContext.principalKeys();
            pins.pin(keys, pinWindow);
        }
    }

    private void count(Reason reason) {
        Counter counter = routed.get(reason);
        if (counter != null) {
            counter.increment();
        }
    }

    private static Map<Reason, Counter> counters(MeterRegistry meters) {
        Map<Reason, Counter> counters = new EnumMap<>(Reason.class);
        if (meters == null) {
            return counters;
        }
        for (Reason reason : Reason.values()) {
            counters.put(reason, Counter.builder("nexora_db_route_total")
                    .description("Connection acquisitions by the routing data source, by target and reason")
                    .tag("target", reason.target().tag())
                    .tag("reason", reason.tag())
                    .register(meters));
        }
        return counters;
    }
}
