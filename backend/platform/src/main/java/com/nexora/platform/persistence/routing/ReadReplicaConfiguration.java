package com.nexora.platform.persistence.routing;

import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.metrics.micrometer.MicrometerMetricsTrackerFactory;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.jdbc.autoconfigure.DataSourceProperties;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.datasource.LazyConnectionDataSourceProxy;
import org.springframework.util.StringUtils;

import javax.sql.DataSource;
import java.sql.Connection;
import java.time.Clock;

/**
 * Replica routing, wired only when {@code nexora.datasource.replica.url} is set.
 *
 * <p>Without it this class contributes nothing and Spring Boot's own {@code DataSourceAutoConfiguration} builds the
 * single {@code spring.datasource} pool, as it always has. With it, the application's {@code DataSource} becomes
 *
 * <pre>
 *   dataSource (@Primary)  LazyConnectionDataSourceProxy
 *     └─ ReadReplicaRoutingDataSource
 *          ├─ primaryDataSource   HikariCP, spring.datasource.* and spring.datasource.hikari.* (unchanged)
 *          └─ replica pool        HikariCP, nexora.datasource.replica.*, read-only
 * </pre>
 *
 * <p>JPA, {@code JdbcTemplate} and the transaction manager all take the {@code @Primary} bean, so no call site
 * changes. Flyway does not: {@code spring.flyway.url/user/password} are set explicitly in {@code application.yml},
 * so migrations always open their own connection to the primary with the migration credentials, whichever pool
 * the application uses.
 *
 * <h2>Why the replica pool is not a bean</h2>
 * Every {@code DataSource} bean joins the {@code db} health contributor, and {@code db} is in the readiness group.
 * A replica outage would then take every API pod out of the load balancer — for a component whose failure the
 * router already absorbs by reading from the primary. Kept private to this configuration, the replica is watched
 * by {@link ReplicaHealthMonitor} and its metrics instead, and still reports HikariCP pool metrics
 * ({@code hikaricp_*{pool="nexora-replica"}}).
 */
@Configuration(proxyBeanMethods = false)
@Conditional(ReplicaConfiguredCondition.class)
@EnableConfigurationProperties(ReplicaRoutingProperties.class)
public class ReadReplicaConfiguration {

    private static final Logger log = LoggerFactory.getLogger(ReadReplicaConfiguration.class);

    /** Exactly the pool Spring Boot would have built, under its own name. */
    @Bean
    @ConfigurationProperties(prefix = "spring.datasource.hikari")
    public HikariDataSource primaryDataSource(DataSourceProperties properties) {
        HikariDataSource dataSource = properties.initializeDataSourceBuilder().type(HikariDataSource.class).build();
        if (StringUtils.hasText(properties.getName())) {
            dataSource.setPoolName(properties.getName());
        }
        return dataSource;
    }

    @Bean(destroyMethod = "close")
    public ReplicaPool replicaPool(ReplicaRoutingProperties properties, HikariDataSource primaryDataSource,
                                   ObjectProvider<MeterRegistry> meters) {
        HikariDataSource replica = new HikariDataSource();
        replica.setPoolName("nexora-replica");
        replica.setJdbcUrl(properties.url());
        replica.setUsername(properties.username());
        replica.setPassword(properties.password());
        if (primaryDataSource.getDriverClassName() != null) {
            replica.setDriverClassName(primaryDataSource.getDriverClassName());
        }
        replica.setReadOnly(true);
        replica.setMaximumPoolSize(properties.maximumPoolSize());
        replica.setMinimumIdle(properties.minimumIdle());
        replica.setConnectionTimeout(properties.connectionTimeout().toMillis());
        // The primary's lifetimes, so both pools recycle connections on the same schedule.
        replica.setIdleTimeout(primaryDataSource.getIdleTimeout());
        replica.setMaxLifetime(primaryDataSource.getMaxLifetime());
        replica.setLeakDetectionThreshold(primaryDataSource.getLeakDetectionThreshold());
        // Start even if the replica is down. The monitor reports it unavailable and every read uses the primary;
        // the default (fail fast) would make a replica outage an API outage at the next deploy.
        replica.setInitializationFailTimeout(-1);
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            replica.setMetricsTrackerFactory(new MicrometerMetricsTrackerFactory(registry));
        }
        log.info("Read replica routing enabled: {}", properties);
        return new ReplicaPool(replica);
    }

    @Bean
    public ReplicaHealthMonitor replicaHealthMonitor(ReplicaPool replicaPool, Clock clock,
                                                     ReplicaRoutingProperties properties,
                                                     ObjectProvider<MeterRegistry> meters) {
        return new ReplicaHealthMonitor(replicaPool.dataSource(), clock, properties, meters.getIfAvailable());
    }

    @Bean
    public PrimaryPinStore primaryPinStore(StringRedisTemplate redis, Clock clock,
                                           ReplicaRoutingProperties properties,
                                           ObjectProvider<MeterRegistry> meters) {
        return new RedisPrimaryPinStore(redis, clock, properties.pinWindow(), meters.getIfAvailable());
    }

    @Bean
    @Primary
    public DataSource dataSource(HikariDataSource primaryDataSource, ReplicaPool replicaPool,
                                 ReplicaHealthMonitor replicaHealthMonitor, PrimaryPinStore primaryPinStore,
                                 ReplicaRoutingProperties properties, ObjectProvider<MeterRegistry> meters) {
        ReadReplicaRoutingDataSource routing = new ReadReplicaRoutingDataSource(primaryDataSource,
                replicaPool.dataSource(), replicaHealthMonitor, primaryPinStore, properties.pinWindow(),
                meters.getIfAvailable());
        LazyConnectionDataSourceProxy lazy = new LazyConnectionDataSourceProxy(routing);
        // Stated rather than discovered: discovery opens a connection at startup, and PostgreSQL's and HikariCP's
        // defaults are these.
        lazy.setDefaultAutoCommit(true);
        lazy.setDefaultTransactionIsolation(Connection.TRANSACTION_READ_COMMITTED);
        return lazy;
    }

    /** Holder for the replica pool, so it is closed with the context without being a {@code DataSource} bean. */
    public static final class ReplicaPool implements AutoCloseable {

        private final HikariDataSource dataSource;

        ReplicaPool(HikariDataSource dataSource) {
            this.dataSource = dataSource;
        }

        public DataSource dataSource() {
            return dataSource;
        }

        @Override
        public void close() {
            dataSource.close();
        }
    }
}
