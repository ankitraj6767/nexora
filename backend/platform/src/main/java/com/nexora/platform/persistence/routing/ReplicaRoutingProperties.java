package com.nexora.platform.persistence.routing;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

import java.time.Duration;

/**
 * {@code nexora.datasource.replica.*}: the optional read replica.
 *
 * <p>Only bound when {@code url} is non-blank ({@link ReplicaConfiguredCondition}). With no URL there is no
 * replica pool, no routing data source and no lag monitor — the application runs on the single
 * auto-configured pool exactly as it did before replica routing existed.
 *
 * @param url              JDBC URL of the replica (an RDS reader endpoint). {@code NEXORA_DB_REPLICA_URL}
 * @param username         login on the replica; defaults to the primary's in {@code application.yml}, because
 *                         roles replicate with everything else
 * @param password         its password
 * @param pinWindow        how long a principal's reads stay on the primary after it commits a write. Must cover
 *                         the replica lag the monitor tolerates, or read-your-writes is not guaranteed
 * @param maxLag           replay lag above which every read goes to the primary
 * @param lagCheckInterval how often the monitor measures lag
 * @param maximumPoolSize  replica pool ceiling
 * @param minimumIdle      replica pool floor
 * @param connectionTimeout how long a request waits for a replica connection before falling back to the primary.
 *                         Short on purpose: a slow replica must cost a read milliseconds, not the pool timeout
 */
@ConfigurationProperties(prefix = "nexora.datasource.replica")
public record ReplicaRoutingProperties(
        String url,
        String username,
        String password,
        @DefaultValue("5s") Duration pinWindow,
        @DefaultValue("2s") Duration maxLag,
        @DefaultValue("2s") Duration lagCheckInterval,
        @DefaultValue("10") int maximumPoolSize,
        @DefaultValue("2") int minimumIdle,
        @DefaultValue("1s") Duration connectionTimeout
) {

    public ReplicaRoutingProperties {
        if (pinWindow == null || pinWindow.isNegative() || pinWindow.isZero()) {
            throw new IllegalArgumentException("nexora.datasource.replica.pin-window must be positive");
        }
        if (maxLag == null || maxLag.isNegative()) {
            throw new IllegalArgumentException("nexora.datasource.replica.max-lag must not be negative");
        }
        if (lagCheckInterval == null || lagCheckInterval.toMillis() < 100) {
            throw new IllegalArgumentException("nexora.datasource.replica.lag-check-interval must be at least 100ms");
        }
        if (maximumPoolSize < 1 || minimumIdle < 0 || minimumIdle > maximumPoolSize) {
            throw new IllegalArgumentException("nexora.datasource.replica pool sizes are inconsistent");
        }
        if (connectionTimeout == null || connectionTimeout.toMillis() < 250) {
            // HikariCP's own floor.
            throw new IllegalArgumentException("nexora.datasource.replica.connection-timeout must be at least 250ms");
        }
    }

    /**
     * How stale a measurement may be before it is not trusted.
     *
     * <p>Three missed checks. A monitor that has stopped reporting is treated exactly like a replica that is
     * lagging: reads go to the primary until it reports again.
     */
    public Duration staleAfter() {
        return lagCheckInterval.multipliedBy(3);
    }

    /** Never printed: the password is omitted. */
    @Override
    public String toString() {
        return "ReplicaRoutingProperties[url=" + url + ", username=" + username + ", pinWindow=" + pinWindow
               + ", maxLag=" + maxLag + ", lagCheckInterval=" + lagCheckInterval + "]";
    }
}
