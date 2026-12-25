package com.nexora.featureflags.domain;

import com.nexora.featureflags.infrastructure.RuntimeConfigStore;
import com.nexora.platform.config.RuntimeSettingContributor;
import com.nexora.platform.config.RuntimeSettingDefinition;
import com.nexora.platform.config.RuntimeSettings;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.audit.AuditRecorder;
import jakarta.annotation.PostConstruct;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Runtime configuration overrides: the {@link RuntimeSettings} implementation, and the staff read/write behind
 * {@code /api/v1/admin/config}.
 *
 * <h2>The catalogue is code</h2>
 * Every overridable key comes from a {@link RuntimeSettingContributor} with a type, a default and hard bounds
 * ({@link RuntimeSettingDefinition}). A write for an unknown key is {@code 404}; a value outside the bounds or of the
 * wrong type is {@code 400 VALIDATION_FAILED}, naming the bounds. The {@code min_value}/{@code max_value} columns are
 * written for the record and never read back as policy.
 *
 * <h2>Cache and invalidation</h2>
 * Reads never touch the database: they answer from an in-memory snapshot. A write updates the row, appends history,
 * audits in the same transaction and — after commit — reloads the local snapshot and increments a version counter
 * in Redis ({@value #VERSION_KEY}). Every instance polls that counter every {@code nexora.runtime-config.poll-interval}
 * and reloads from PostgreSQL when it moves. If Redis is unavailable the poll falls back to reloading from PostgreSQL
 * every {@code nexora.runtime-config.db-refresh-interval}, so a Redis outage delays propagation instead of stopping
 * it. If PostgreSQL is unavailable too, the last snapshot stays in force; a process that never loaded one runs on the
 * code defaults.
 *
 * <h2>Rate limits</h2>
 * {@code ratelimit.*} keys need {@code config:ratelimit:write} in addition to {@code config:write}, and their bounds
 * ({@code EffectiveLimits.rateLimitDefinitions}) keep every limiter above zero and every fail-closed security limiter
 * — login, OTP, SMS, signup, password reset — at no more than twice its baseline.
 */
@Service
public class RuntimeConfigService implements RuntimeSettings {

    private static final Logger log = LoggerFactory.getLogger(RuntimeConfigService.class);

    static final String VERSION_KEY = "nexora:v1:runtime-config:version";
    private static final String ENDPOINT = "admin.config.history";

    private final RuntimeConfigStore store;
    private final StringRedisTemplate redis;
    private final AuditRecorder audit;
    private final SignedCursor cursors;
    private final Clock clock;
    private final Map<String, RuntimeSettingDefinition> catalogue;
    private final Duration dbRefresh;

    private record Snapshot(Map<String, String> overrides, Map<String, RuntimeConfigStore.Row> rows) {}
    private volatile Snapshot snapshot = new Snapshot(Map.of(), Map.of());
    private final AtomicLong localVersion = new AtomicLong();
    private volatile String lastRedisVersion;
    private volatile Instant lastDbLoad = Instant.EPOCH;

    public RuntimeConfigService(RuntimeConfigStore store,
                                StringRedisTemplate redis,
                                AuditRecorder audit,
                                SignedCursor cursors,
                                Clock clock,
                                List<RuntimeSettingContributor> contributors,
                                @org.springframework.beans.factory.annotation.Value(
                                        "${nexora.runtime-config.db-refresh-interval:PT60S}") Duration dbRefresh) {
        this.store = store;
        this.redis = redis;
        this.audit = audit;
        this.cursors = cursors;
        this.clock = clock;
        this.dbRefresh = dbRefresh;
        Map<String, RuntimeSettingDefinition> all = new LinkedHashMap<>();
        for (RuntimeSettingContributor contributor : contributors) {
            for (RuntimeSettingDefinition definition : contributor.runtimeSettings()) {
                if (all.putIfAbsent(definition.key(), definition) != null) {
                    // Two modules claiming one key would each believe they own the override.
                    throw new IllegalStateException("Duplicate runtime setting key: " + definition.key());
                }
            }
        }
        this.catalogue = Map.copyOf(all);
    }

    @PostConstruct
    void initialLoad() {
        reload("startup");
    }

    // ------------------------------------------------------------------ RuntimeSettings

    @Override
    public Optional<String> override(String key) {
        return Optional.ofNullable(snapshot.overrides().get(key));
    }

    @Override
    public long version() {
        return localVersion.get();
    }

    @Override
    public Optional<RuntimeSettingDefinition> definition(String key) {
        return Optional.ofNullable(catalogue.get(key));
    }

    // ------------------------------------------------------------------ propagation

    /** Polls the Redis version counter; reloads from PostgreSQL when it moved, or periodically without Redis. */
    @Scheduled(fixedDelayString = "${nexora.runtime-config.poll-interval:PT5S}",
            initialDelayString = "${nexora.runtime-config.poll-interval:PT5S}")
    public void poll() {
        String current;
        try {
            current = redis.opsForValue().get(VERSION_KEY);
        } catch (RuntimeException redisDown) {
            if (Duration.between(lastDbLoad, clock.instant()).compareTo(dbRefresh) >= 0) {
                reload("db-fallback");
            }
            return;
        }
        String normalised = current == null ? "0" : current;
        if (!normalised.equals(lastRedisVersion)) {
            lastRedisVersion = normalised;
            reload("redis-version");
        }
    }

    private synchronized void reload(String why) {
        try {
            Map<String, String> next = new HashMap<>();
            Map<String, RuntimeConfigStore.Row> nextRows = new HashMap<>();
            for (RuntimeConfigStore.Row row : store.all()) {
                if (catalogue.containsKey(row.key())) {
                    if (row.value() != null) {
                        next.put(row.key(), row.value());
                    }
                    nextRows.put(row.key(), row);
                }
            }
            lastDbLoad = clock.instant();
            boolean changed = !next.equals(snapshot.overrides());
            snapshot = new Snapshot(Map.copyOf(next), Map.copyOf(nextRows));
            if (changed) {
                localVersion.incrementAndGet();
                log.info("Runtime configuration reloaded ({}): {} override(s)", why, next.size());
            }
        } catch (RuntimeException e) {
            // Keep the snapshot we have. A store outage must not change a limit in either direction.
            log.warn("Runtime configuration reload ({}) failed; keeping the current snapshot: {}", why, e.getMessage());
        }
    }

    private void afterCommitPublish() {
        Runnable publish = () -> {
            reload("local-write");
            try {
                Long v = redis.opsForValue().increment(VERSION_KEY);
                lastRedisVersion = v == null ? lastRedisVersion : Long.toString(v);
            } catch (RuntimeException e) {
                log.warn("Could not publish the runtime configuration version; other instances will pick the change "
                        + "up on their database refresh: {}", e.getMessage());
            }
        };
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    publish.run();
                }
            });
        } else {
            publish.run();
        }
    }

    // ------------------------------------------------------------------ staff surface

    public List<Setting> list() {
        Snapshot current = snapshot;
        List<Setting> out = new ArrayList<>();
        catalogue.values().stream()
                .sorted(Comparator.comparing(RuntimeSettingDefinition::key))
                .forEach(definition -> out.add(settingOf(definition, current.rows().get(definition.key()))));
        return out;
    }

    public Setting read(String key) {
        return settingOf(requireKnown(key));
    }

    /**
     * Sets or clears an override.
     *
     * @param value           the new value in the definition's format, or null to revert to the default
     * @param expectedVersion when present, the write is refused with {@code 409} unless it matches the current
     *                        version — so two operators editing at once cannot silently overwrite each other
     */
    @Transactional
    public Setting write(NexoraPrincipal actor, String key, String value, Integer expectedVersion, String reason) {
        RuntimeSettingDefinition definition = requireKnown(key);
        if (definition.rateLimit() && !actor.hasPermission(Permission.CONFIG_RATELIMIT_WRITE)) {
            throw new NexoraException(ErrorCode.FORBIDDEN,
                    "Changing a rate limit needs " + Permission.CONFIG_RATELIMIT_WRITE + ".");
        }
        String canonical = null;
        if (value != null) {
            canonical = definition.canonicalise(value).orElseThrow(() -> NexoraException.validation("value",
                    "OUT_OF_BOUNDS", boundsMessage(definition)));
        }
        // Lock even an absent override (first set or after a revert), before evaluating the CAS.
        store.lockKey(key);
        Instant now = clock.instant();
        Optional<RuntimeConfigStore.Row> existing = store.find(key);
        RuntimeConfigStore.Row current = existing.orElseGet(() -> store.reverted(key).orElse(null));
        int currentVersion = current == null ? 0 : current.version();
        if (expectedVersion != null && expectedVersion != currentVersion) {
            throw new NexoraException(ErrorCode.CONFLICT,
                    "Someone else changed this setting. Reload and try again.");
        }
        String oldValue = existing.map(RuntimeConfigStore.Row::value).orElse(null);
        if (java.util.Objects.equals(oldValue, canonical)) {
            // Return the authoritative locked row (or history tombstone), not a possibly stale pod cache.
            return settingOf(definition, current);
        }
        int nextVersion = Math.max(currentVersion, store.lastVersion(key)) + 1;
        if (canonical == null) {
            store.delete(key);
        } else {
            store.upsert(key, canonical, definition.type().name(), truncate(definition.description(), 500),
                    definition.min(), definition.max(), actor.userId(), now, nextVersion);
        }
        store.appendHistory(Uuid7.generate(), key, oldValue, canonical, nextVersion, reason, actor.userId(), now);

        Map<String, Object> before = new LinkedHashMap<>();
        before.put("key", key);
        before.put("value", oldValue == null ? "(default) " + definition.defaultValue() : oldValue);
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("key", key);
        after.put("value", canonical == null ? "(default) " + definition.defaultValue() : canonical);
        after.put("version", nextVersion);
        audit.record(AuditRecorder.Entry.write(actor,
                definition.rateLimit() ? "admin.config.ratelimit-updated" : "admin.config.updated",
                "RUNTIME_CONFIG", null, null, reason, before, after));

        log.warn("Runtime setting {} changed by {}: {} -> {} (v{})", key, actor.userId(), oldValue, canonical,
                nextVersion);
        afterCommitPublish();
        // What the caller sees is the committed state as this instance will serve it once the commit lands.
        Setting view = settingOf(definition);
        return new Setting(view.key(), view.type(), view.description(), view.min(), view.max(),
                view.defaultValue(), canonical, canonical == null ? definition.defaultValue() : canonical,
                definition.rateLimit(), now, actor.userId(), nextVersion);
    }

    public Page<HistoryEntry> history(NexoraPrincipal viewer, String key, String cursor, int limit) {
        requireKnown(key);
        int capped = Math.clamp(limit, 1, 100);
        String filter = SignedCursor.filterHash(key);
        Optional<Cursor> decoded = cursors.decode(cursor, viewer.userId(), ENDPOINT, filter);
        List<RuntimeConfigStore.HistoryRow> page = store.history(key, decoded.map(Cursor::sortKeyAsInstant).orElse(null),
                decoded.map(Cursor::lastId).orElse(null), capped + 1);
        String next = null;
        if (page.size() > capped) {
            page = page.subList(0, capped);
            RuntimeConfigStore.HistoryRow last = page.getLast();
            next = cursors.encode(Cursor.ofInstant(last.changedAt(), last.id(), viewer.userId(), ENDPOINT, filter,
                    clock.instant()));
        }
        return Page.of(page.stream().map(r -> new HistoryEntry(r.id(), r.key(), r.oldValue(), r.newValue(),
                r.version(), r.reason(), r.changedBy(), r.changedAt())).toList(), next);
    }

    private Setting settingOf(RuntimeSettingDefinition definition) {
        return settingOf(definition, snapshot.rows().get(definition.key()));
    }

    private Setting settingOf(RuntimeSettingDefinition definition, RuntimeConfigStore.Row row) {
        String override = row == null ? null : row.value();
        // An override stored under wider, older bounds is shown but not in effect.
        String effective = override != null && definition.canonicalise(override).isPresent()
                ? override : definition.defaultValue();
        return new Setting(definition.key(), definition.type().name(), definition.description(),
                boundOf(definition, definition.min()), boundOf(definition, definition.max()),
                definition.defaultValue(), override, effective, definition.rateLimit(),
                row == null ? null : row.updatedAt(), row == null ? null : row.updatedBy(),
                row == null ? 0 : row.version());
    }

    private static String boundOf(RuntimeSettingDefinition definition, java.math.BigDecimal bound) {
        return definition.type() == RuntimeSettingDefinition.Type.DURATION
                ? Duration.ofSeconds(bound.longValue()).toString()
                : bound.toPlainString();
    }

    private static String boundsMessage(RuntimeSettingDefinition definition) {
        return "%s must be %s between %s and %s.".formatted(definition.key(),
                definition.type() == RuntimeSettingDefinition.Type.DURATION ? "an ISO-8601 duration" : "a whole number",
                boundOf(definition, definition.min()), boundOf(definition, definition.max()));
    }

    private RuntimeSettingDefinition requireKnown(String key) {
        RuntimeSettingDefinition definition = key == null ? null : catalogue.get(key);
        if (definition == null) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        return definition;
    }

    private static String truncate(String value, int max) {
        return value == null ? null : value.length() > max ? value.substring(0, max) : value;
    }

    // ------------------------------------------------------------------ types

    /**
     * @param min            inclusive; seconds rendered as an ISO duration for DURATION settings
     * @param override       the stored override, or null when the default applies
     * @param effectiveValue what the platform enforces now
     * @param rateLimit      writing needs {@code config:ratelimit:write} as well
     * @param version        optimistic-concurrency token for {@code expectedVersion}
     */
    public record Setting(String key, String type, String description, String min, String max, String defaultValue,
                          String override, String effectiveValue, boolean rateLimit, Instant updatedAt,
                          UUID updatedBy, int version) {
    }

    public record HistoryEntry(UUID id, String key, String oldValue, String newValue, int version, String reason,
                               UUID changedBy, Instant changedAt) {
    }
}
