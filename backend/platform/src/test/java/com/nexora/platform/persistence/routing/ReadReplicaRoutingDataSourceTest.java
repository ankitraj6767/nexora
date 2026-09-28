package com.nexora.platform.persistence.routing;

import com.nexora.platform.persistence.routing.ReadRoutingPolicy.PinState;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.datasource.ConnectionProxy;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DataSourceUtils;
import org.springframework.jdbc.datasource.LazyConnectionDataSourceProxy;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import javax.sql.DataSource;
import java.io.PrintWriter;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import java.util.logging.Logger;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The routing data source wired exactly as {@code ReadReplicaConfiguration} wires it — behind a
 * {@link LazyConnectionDataSourceProxy}, driven by a real Spring transaction manager — against two in-memory stub
 * pools that record which one served each statement.
 *
 * <p>No database and no Docker: what is under test is which pool a transaction lands on, which is decided before
 * any SQL reaches a server. The SQL the lag monitor runs was verified separately against PostgreSQL 16.
 */
class ReadReplicaRoutingDataSourceTest {

    private static final UUID USER = UUID.fromString("018f0000-0000-7000-8000-000000000001");

    private final StubPool primary = new StubPool("primary");
    private final StubPool replica = new StubPool("replica");
    private final FakePins pins = new FakePins();
    private final MutableClock clock = new MutableClock(Instant.parse("2026-01-01T00:00:00Z"));
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private ReplicaHealthMonitor health;
    private TransactionTemplate readOnly;
    private TransactionTemplate readWrite;
    private DataSource dataSource;

    @BeforeEach
    void wire() {
        ReplicaRoutingProperties properties = new ReplicaRoutingProperties("jdbc:postgresql://replica/nexora",
                "nexora_api", "x", Duration.ofSeconds(5), Duration.ofSeconds(2), Duration.ofSeconds(2), 4, 0,
                Duration.ofSeconds(1));
        health = new ReplicaHealthMonitor(replica, clock, properties, meters);
        ReadReplicaRoutingDataSource routing = new ReadReplicaRoutingDataSource(primary, replica, health, pins,
                properties.pinWindow(), meters);
        LazyConnectionDataSourceProxy lazy = new LazyConnectionDataSourceProxy(routing);
        lazy.setDefaultAutoCommit(true);
        lazy.setDefaultTransactionIsolation(Connection.TRANSACTION_READ_COMMITTED);
        dataSource = lazy;

        DataSourceTransactionManager tm = new DataSourceTransactionManager(lazy);
        readOnly = new TransactionTemplate(tm);
        readOnly.setReadOnly(true);
        readWrite = new TransactionTemplate(tm);

        replica.lagSeconds = 0.05;
        health.probe();
        replica.served.clear();
    }

    @AfterEach
    void clear() {
        RequestContextHolder.resetRequestAttributes();
        CurrentPrincipal.clear();
    }

    private void inRequest() {
        RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(new MockHttpServletRequest()));
    }

    private static void signedIn() {
        CurrentPrincipal.set(new NexoraPrincipal(
                USER, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T2,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), null, null, "en", null));
    }

    /** Runs one statement in a transaction and returns the pool that served it. */
    private String servedBy(TransactionTemplate template) {
        return template.execute(status -> statementPool());
    }

    private String statementPool() {
        Connection connection = DataSourceUtils.getConnection(dataSource);
        try (Statement statement = connection.createStatement()) {
            statement.execute("SELECT 1");
            Connection target = ((ConnectionProxy) connection).getTargetConnection();
            return ((Tagged) target).pool();
        } catch (SQLException e) {
            throw new IllegalStateException(e);
        } finally {
            DataSourceUtils.releaseConnection(connection, dataSource);
        }
    }

    private double routed(String target, String reason) {
        var counter = meters.find("nexora_db_route_total").tag("target", target).tag("reason", reason).counter();
        return counter == null ? 0 : counter.count();
    }

    @Nested
    @DisplayName("choosing a pool")
    class Choosing {

        @Test
        @DisplayName("a read-only transaction in a request reads the replica")
        void readOnlyInRequest() {
            inRequest();
            signedIn();
            assertThat(servedBy(readOnly)).isEqualTo("replica");
            assertThat(routed("replica", "read_only")).isEqualTo(1);
        }

        @Test
        @DisplayName("a read-write transaction uses the primary")
        void readWrite() {
            inRequest();
            assertThat(servedBy(readWrite)).isEqualTo("primary");
            assertThat(routed("primary", "write")).isEqualTo(1);
        }

        @Test
        @DisplayName("a read-only transaction off a request thread (scheduler, worker) uses the primary")
        void background() {
            assertThat(servedBy(readOnly)).isEqualTo("primary");
            assertThat(routed("primary", "background")).isEqualTo(1);
        }

        @Test
        @DisplayName("DatabaseRouting.onPrimary forces the primary for a read-only transaction")
        void forced() {
            inRequest();
            assertThat(DatabaseRouting.onPrimary(() -> servedBy(readOnly))).isEqualTo("primary");
            assertThat(servedBy(readOnly)).isEqualTo("replica");
        }

        @Test
        @DisplayName("a transaction that runs no statement takes no connection and routes nothing")
        void lazy() {
            inRequest();
            readOnly.executeWithoutResult(status -> { });
            assertThat(primary.served).isEmpty();
            assertThat(replica.served).isEmpty();
        }
    }

    @Nested
    @DisplayName("read-your-writes")
    class ReadYourWrites {

        @Test
        @DisplayName("after a write commits, the rest of the request and the principal are pinned to the primary")
        void pinsAfterCommit() {
            inRequest();
            signedIn();
            assertThat(servedBy(readWrite)).isEqualTo("primary");

            assertThat(servedBy(readOnly)).isEqualTo("primary");
            assertThat(routed("primary", "request_pinned")).isEqualTo(1);
            assertThat(pins.pinned).containsExactly(List.of("u:" + USER));
            assertThat(pins.window).isEqualTo(Duration.ofSeconds(5));

            // The principal's next request, on this or any instance, finds the pin.
            RequestContextHolder.resetRequestAttributes();
            inRequest();
            assertThat(servedBy(readOnly)).isEqualTo("primary");
            assertThat(routed("primary", "principal_pinned")).isEqualTo(1);

            // Once the window has passed, it reads the replica again.
            pins.expire();
            RequestContextHolder.resetRequestAttributes();
            inRequest();
            assertThat(servedBy(readOnly)).isEqualTo("replica");
        }

        @Test
        @DisplayName("a rolled-back write pins nothing")
        void rollbackDoesNotPin() {
            inRequest();
            signedIn();
            readWrite.executeWithoutResult(status -> {
                statementPool();
                status.setRollbackOnly();
            });
            assertThat(pins.pinned).isEmpty();
            assertThat(servedBy(readOnly)).isEqualTo("replica");
        }

        @Test
        @DisplayName("one pin per transaction, however many statements it runs")
        void onePinPerTransaction() {
            inRequest();
            signedIn();
            readWrite.executeWithoutResult(status -> {
                statementPool();
                statementPool();
            });
            assertThat(pins.pinned).hasSize(1);
        }

        @Test
        @DisplayName("an unanswerable pin store sends reads to the primary")
        void pinStoreDown() {
            inRequest();
            signedIn();
            pins.down = true;
            assertThat(servedBy(readOnly)).isEqualTo("primary");
            assertThat(routed("primary", "pin_unknown")).isEqualTo(1);
        }

        @Test
        @DisplayName("the pin lookup is made once per request, not once per transaction")
        void lookupCachedPerRequest() {
            inRequest();
            signedIn();
            servedBy(readOnly);
            servedBy(readOnly);
            servedBy(readOnly);
            assertThat(pins.lookups).isEqualTo(1);
        }
    }

    @Nested
    @DisplayName("replica health")
    class Health {

        @Test
        @DisplayName("lag above max-lag routes reads to the primary until it recovers")
        void lagGuard() {
            inRequest();
            replica.lagSeconds = 3.0;
            health.probe();
            assertThat(servedBy(readOnly)).isEqualTo("primary");
            assertThat(routed("primary", "replica_lagging")).isEqualTo(1);

            replica.lagSeconds = 0.1;
            health.probe();
            assertThat(servedBy(readOnly)).isEqualTo("replica");
        }

        @Test
        @DisplayName("a monitor that stops reporting is not trusted")
        void staleMeasurement() {
            inRequest();
            clock.advance(Duration.ofSeconds(7));
            assertThat(servedBy(readOnly)).isEqualTo("primary");
            assertThat(routed("primary", "replica_unavailable")).isEqualTo(1);
        }

        @Test
        @DisplayName("a failed probe marks the replica unavailable")
        void failedProbe() {
            inRequest();
            replica.refuse = true;
            health.probe();
            assertThat(servedBy(readOnly)).isEqualTo("primary");
        }

        @Test
        @DisplayName("a refused replica connection falls back to the primary and the read succeeds")
        void failover() {
            inRequest();
            replica.refuse = true;
            assertThat(servedBy(readOnly)).isEqualTo("primary");
            assertThat(routed("primary", "replica_failover")).isEqualTo(1);
            // And the next read does not wait on the replica again.
            assertThat(servedBy(readOnly)).isEqualTo("primary");
            assertThat(routed("primary", "replica_unavailable")).isEqualTo(1);
        }
    }

    @Test
    @DisplayName("a device id is pinned as a hash, never raw")
    void deviceKeyIsHashed() {
        assertThat(RequestPinContext.hash("device-123"))
                .isEqualTo(RequestPinContext.hash("device-123"))
                .isNotEqualTo(RequestPinContext.hash("device-124"))
                .doesNotContain("device");
    }

    // ------------------------------------------------------------------ fakes

    /** Implemented by stub connections so a test can ask which pool one came from. */
    interface Tagged {
        String pool();
    }

    /** A DataSource whose connections accept anything and remember their pool. */
    static final class StubPool implements DataSource {

        final String name;
        final List<String> served = new ArrayList<>();
        volatile boolean refuse;
        volatile double lagSeconds;

        StubPool(String name) {
            this.name = name;
        }

        @Override
        public Connection getConnection() throws SQLException {
            if (refuse) {
                throw new SQLException(name + " refused");
            }
            served.add(name);
            AtomicReference<Boolean> autoCommit = new AtomicReference<>(true);
            return (Connection) Proxy.newProxyInstance(getClass().getClassLoader(),
                    new Class<?>[]{Connection.class, Tagged.class}, (proxy, method, args) -> switch (method.getName()) {
                        case "pool" -> name;
                        case "getAutoCommit" -> autoCommit.get();
                        case "setAutoCommit" -> {
                            autoCommit.set((Boolean) args[0]);
                            yield null;
                        }
                        case "isReadOnly", "isClosed" -> false;
                        case "getTransactionIsolation" -> Connection.TRANSACTION_READ_COMMITTED;
                        case "createStatement" -> statement();
                        case "unwrap" -> proxy;
                        case "isWrapperFor" -> false;
                        case "hashCode" -> System.identityHashCode(proxy);
                        case "equals" -> proxy == args[0];
                        case "toString" -> "StubConnection[" + name + "]";
                        default -> null;
                    });
        }

        private Statement statement() {
            return (Statement) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[]{Statement.class},
                    (proxy, method, args) -> switch (method.getName()) {
                        case "executeQuery" -> resultSet();
                        case "execute" -> true;
                        case "hashCode" -> System.identityHashCode(proxy);
                        case "equals" -> proxy == args[0];
                        default -> null;
                    });
        }

        /** One row, one column: the lag the monitor's query would return. */
        private ResultSet resultSet() {
            boolean[] consumed = {false};
            return (ResultSet) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[]{ResultSet.class},
                    (proxy, method, args) -> switch (method.getName()) {
                        case "next" -> {
                            boolean first = !consumed[0];
                            consumed[0] = true;
                            yield first;
                        }
                        case "getDouble" -> lagSeconds;
                        case "wasNull" -> false;
                        case "hashCode" -> System.identityHashCode(proxy);
                        case "equals" -> proxy == args[0];
                        default -> null;
                    });
        }

        @Override public Connection getConnection(String username, String password) throws SQLException {
            return getConnection();
        }
        @Override public PrintWriter getLogWriter() { return null; }
        @Override public void setLogWriter(PrintWriter out) { }
        @Override public void setLoginTimeout(int seconds) { }
        @Override public int getLoginTimeout() { return 0; }
        @Override public Logger getParentLogger() { return Logger.getGlobal(); }
        @Override public <T> T unwrap(Class<T> iface) { return null; }
        @Override public boolean isWrapperFor(Class<?> iface) { return false; }
    }

    /** In-memory pin store with an on/off failure switch. */
    static final class FakePins implements PrimaryPinStore {

        final List<List<String>> pinned = new ArrayList<>();
        Duration window;
        boolean down;
        int lookups;
        private final java.util.Set<String> live = new java.util.HashSet<>();

        @Override
        public PinState lookup(Collection<String> keys) {
            lookups++;
            if (down) {
                return PinState.UNKNOWN;
            }
            return keys.stream().anyMatch(live::contains) ? PinState.PINNED : PinState.NOT_PINNED;
        }

        @Override
        public void pin(Collection<String> keys, Duration window) {
            this.window = window;
            pinned.add(List.copyOf(keys));
            live.addAll(keys);
        }

        void expire() {
            live.clear();
        }
    }

    static final class MutableClock extends Clock {

        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration by) {
            now = now.plus(by);
        }

        @Override public ZoneOffset getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(java.time.ZoneId zone) { return this; }
        @Override public Instant instant() { return now; }
    }
}
