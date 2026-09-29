package com.nexora.featureflags.domain;

import com.fasterxml.jackson.core.type.TypeReference;
import com.nexora.featureflags.api.EvaluationContext;
import com.nexora.featureflags.api.FeatureFlags;
import com.nexora.featureflags.api.FlagDefinition;
import com.nexora.featureflags.infrastructure.FlagStore;
import com.nexora.platform.cache.CacheKey;
import com.nexora.platform.cache.CacheNamespace;
import com.nexora.platform.cache.CachePort;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.web.RequestContext;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * The {@link FeatureFlags} implementation.
 *
 * <h2>The whole flag set is one cache entry</h2>
 * Not one per flag, and not one per {@code (flag, account)} pair. A page renders a dozen gated components,
 * so a per-flag cache is a dozen Redis round trips; and a per-pair cache would be one entry per account
 * per flag, which for a million accounts and forty flags is forty million keys with no way to invalidate
 * them when a flag changes.
 *
 * <p>Instead the <em>definitions</em> are cached — they are identical for everybody — and the evaluation is
 * done in-process per request. {@link FlagEvaluator} is pure and cheap (a CRC32 over two short strings), so
 * evaluating forty flags per request costs far less than one network hop.
 *
 * <p>This is why {@code CacheNamespace.FEATURE_FLAG} opts into absence caching: the entry is a whole map,
 * and an empty map is a legitimate value on a fresh deployment.
 *
 * <h2>Fail-open and fail-closed, in the same class</h2>
 * {@link #isEnabled} defaults false and {@link #isSubsystemAvailable} defaults true. Both directions are
 * implemented here rather than left to callers, because a caller writing its own try/catch will pick
 * whichever default it happened to think of — and getting the kill-switch one backwards turns an
 * unreadable table into a total outage.
 */
@Service
public class FeatureFlagService implements FeatureFlags {

    private static final Logger log = LoggerFactory.getLogger(FeatureFlagService.class);

    /** One key for the whole set. See the class javadoc. */
    private static final CacheKey ALL_FLAGS = CacheKey.of("all", "v1");

    private static final TypeReference<Map<String, FlagDefinition>> DEFINITIONS =
            new TypeReference<>() {
            };

    private final FlagStore store;
    private final CachePort cache;
    private final MeterRegistry meterRegistry;

    /**
     * Flags that reached 100% long enough ago to be dead code.
     *
     * <p>Delegates straight to the store and exists so the controller does not have to inject the store to
     * answer one question. That is not indirection for its own sake: {@code FeatureFlagController} previously
     * held a {@code FlagStore} solely for this and {@link #definitions()}, which meant the {@code web} layer
     * could reach every query on it — including the writes — with no layer in between deciding what a client
     * may see.
     *
     * <p>Deliberately not cached. It is a staff-only operations read taken occasionally, and a stale answer
     * here would have somebody deleting a flag that was rolled back five minutes ago.
     */
    public java.util.List<com.nexora.featureflags.api.StaleFlag> findStale(java.time.Duration olderThan) {
        return store.findStale(olderThan);
    }

    /**
     * Every flag definition, uncached.
     *
     * <p>The operator surface, and deliberately <b>not</b> the cached copy the private {@code definitions()}
     * serves to the evaluation path: somebody who has just changed a rollout percentage needs to see what the
     * database says, not what the cache is still serving for the rest of its TTL. Reading through the cache
     * here would make the configuration screen disagree with the change the operator just made, which reads
     * as the write having failed.
     */
    public Map<String, FlagDefinition> allDefinitions() {
        return store.loadAll();
    }

    /** One flag's current definition, uncached. See {@link #allDefinitions()} for why uncached. */
    public Optional<FlagDefinition> definition(String flagKey) {
        return Optional.ofNullable(store.loadAll().get(flagKey));
    }

    /**
     * Applies a master switch and rollout percentage.
     *
     * <p>Does <b>not</b> invalidate the cache. The caller does that explicitly via {@link #invalidate()},
     * because {@code CachePort.evict} throws on failure and the controller needs to fail the request when a
     * change could not be published — an operator told a kill switch was pulled must not have to wonder
     * whether it reached the other instances.
     *
     * @return false when the flag no longer exists, which means a concurrent delete won the race
     */
    public boolean updateRollout(String flagKey, boolean enabled, int rolloutPercent, UUID actorId) {
        return store.updateRollout(flagKey, enabled, rolloutPercent, actorId);
    }

    /**
     * Replaces a flag's targeting rules with an already-validated list ({@link FlagRuleValidator}).
     *
     * <p>Like {@link #updateRollout}, does not invalidate the cache: the caller does, so a change that could not be
     * published fails the request.
     *
     * @return false when the flag no longer exists
     */
    public boolean replaceRules(String flagKey, java.util.List<com.nexora.featureflags.api.TargetingRule> rules,
                                UUID actorId) {
        return store.replaceRules(flagKey, rules, actorId);
    }

    public FeatureFlagService(FlagStore store, CachePort cache, MeterRegistry meterRegistry) {
        this.store = store;
        this.cache = cache;
        this.meterRegistry = meterRegistry;
    }

    @Override
    public boolean isEnabled(String flagKey, EvaluationContext context) {
        if (flagKey == null || flagKey.isBlank()) {
            return false;
        }
        Optional<Map<String, FlagDefinition>> definitions = definitions();
        if (definitions.isEmpty()) {
            // Fail CLOSED. An unreadable flag store must not enable a feature.
            degraded(flagKey, "closed");
            return false;
        }
        boolean result = FlagEvaluator.isEnabled(definitions.get().get(flagKey), context);
        count(flagKey, result);
        return result;
    }

    @Override
    public boolean isEnabled(String flagKey) {
        return isEnabled(flagKey, currentContext());
    }

    @Override
    public boolean isSubsystemAvailable(String killSwitchKey) {
        if (killSwitchKey == null || killSwitchKey.isBlank()) {
            // A missing key is a programming error, not an incident. Available, because refusing here
            // would let a typo take a subsystem down.
            return true;
        }
        Optional<Map<String, FlagDefinition>> definitions = definitions();
        if (definitions.isEmpty()) {
            // Fail OPEN — the opposite of isEnabled, and the reason both live in this class. If the flag
            // store is unreachable, search keeps working rather than stopping because we could not
            // confirm it was allowed to run.
            degraded(killSwitchKey, "open");
            return true;
        }
        FlagDefinition definition = definitions.get().get(killSwitchKey);
        if (definition == null) {
            // An absent kill switch means nobody has ever needed to pull it. Available.
            return true;
        }
        // Only the master switch. Targeting and percentage are ignored deliberately: incident response is
        // "off for everybody, now", and a partially-pulled kill switch is not one.
        boolean available = definition.enabled();
        if (!available) {
            // Logged at warn on every read, which is intentional. A subsystem being off is a state
            // somebody chose during an incident, and it is exactly the state people forget to undo.
            log.warn("Kill switch '{}' is engaged; the subsystem is deliberately unavailable",
                    killSwitchKey);
        }
        return available;
    }

    @Override
    public Map<String, Boolean> resolveAll(EvaluationContext context) {
        Optional<Map<String, FlagDefinition>> definitions = definitions();
        if (definitions.isEmpty()) {
            return Map.of();
        }
        Map<String, Boolean> resolved = new LinkedHashMap<>();
        definitions.get().forEach((key, definition) ->
                resolved.put(key, FlagEvaluator.isEnabled(definition, context)));
        return Map.copyOf(resolved);
    }

    /**
     * Drops the cached definitions so the next read reloads them.
     *
     * <p>Called after any write. This is what makes a kill switch take effect in about the time one Redis
     * round trip takes rather than at the cache TTL — which for an incident is the difference between a
     * control and a five-minute wait.
     *
     * <p>Note that {@code CachePort.evict} <b>throws</b> on failure, and that is wanted here: a write that
     * could not be published is one whose caller must not report success, because the operator would
     * otherwise believe the switch was pulled.
     */
    public void invalidate() {
        cache.evict(CacheNamespace.FEATURE_FLAG, ALL_FLAGS);
        log.info("Feature flag definitions invalidated");
    }

    /**
     * The cached definition set, or empty when it cannot be produced.
     *
     * <p>Empty is the failure signal the two default directions branch on. It is deliberately not an
     * exception: an exception here would have to be caught by every call site, and a missed catch would
     * turn a flag lookup into a failed request.
     */
    private Optional<Map<String, FlagDefinition>> definitions() {
        try {
            return cache.getOrLoad(
                    CacheNamespace.FEATURE_FLAG,
                    ALL_FLAGS,
                    DEFINITIONS,
                    () -> Optional.of(store.loadAll()));
        } catch (RuntimeException e) {
            // The loader threw, so the database is unreachable or the query failed. CachePort's read path
            // already fails open to the loader; this is the loader itself failing.
            log.error("Could not load feature flag definitions: {}", e.getMessage());
            return Optional.empty();
        }
    }

    /**
     * The context for the current request.
     *
     * <p>Country comes from the principal ({@code NexoraPrincipal.countryCode}, the account's declared country,
     * loaded with the principal), never from a header — a client-chosen country would make a geo-staged rollout
     * opt-in for anybody who read the client source. It is frequently null, and then a {@code COUNTRY} rule does not
     * match in either direction, which fails closed.
     *
     * <p>Region is still absent: the principal does not carry the privacy region, so a {@code REGION} rule matches
     * nothing. The rules editor says so beside any such rule.
     */
    private EvaluationContext currentContext() {
        NexoraPrincipal principal = CurrentPrincipal.get();
        String platform = RequestContext.platform().orElse(null);
        String appVersion = RequestContext.appVersion().orElse(null);

        if (principal == null || principal.isAnonymous()) {
            return new EvaluationContext(
                    Optional.empty(),
                    Optional.ofNullable(platform),
                    Optional.ofNullable(appVersion),
                    Optional.empty(),
                    Optional.empty(),
                    java.util.Set.of(),
                    Optional.empty());
        }
        return new EvaluationContext(
                Optional.of(principal.userId()),
                Optional.ofNullable(platform),
                Optional.ofNullable(appVersion),
                Optional.ofNullable(principal.countryCode()),
                Optional.empty(),
                principal.roles(),
                Optional.ofNullable(principal.trustLevel()));
    }

    // ------------------------------------------------------------------ telemetry

    /**
     * Counts evaluations by flag and outcome.
     *
     * <p>The flag key is a legitimate low-cardinality metric tag — there are tens of flags and the set
     * changes at deploy speed, not per request. This is the distinction {@code ObservabilityConfiguration}
     * exists to police: a flag key is bounded, an account id is not.
     */
    private void count(String flagKey, boolean result) {
        meterRegistry.counter("nexora_featureflag_evaluations_total",
                "flag", flagKey,
                "result", Boolean.toString(result)).increment();
    }

    private void degraded(String flagKey, String direction) {
        meterRegistry.counter("nexora_featureflag_degraded_total",
                "flag", flagKey,
                "default", direction).increment();
    }

    /** Records who changed a flag, for the controller's audit line. */
    public Optional<UUID> currentActor() {
        NexoraPrincipal principal = CurrentPrincipal.get();
        return principal == null || principal.isAnonymous()
                ? Optional.empty()
                : Optional.of(principal.userId());
    }
}
