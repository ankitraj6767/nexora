package com.nexora.moderation.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.infrastructure.PolicyRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Reads the policy taxonomy and makes it typed.
 *
 * <h2>Cached, and versioned rather than refreshed</h2>
 * The in-force policy is parsed once and cached. A revision is a new row with a new version, not an edit to
 * an existing one, so the cache cannot go stale in a way that matters: an old version stays correct forever
 * and is what an old decision is judged against.
 *
 * <p>{@link #inForce()} is what a new case uses. {@link #version(int)} is what an appeal uses, and the
 * difference is the whole reason policy is versioned — an appeal against a decision made in March must be
 * judged by March's rules, or a tightening in April silently becomes retroactive.
 *
 * <h2>Fail loudly, at startup</h2>
 * A reason with no taxonomy entry would produce a case with no severity, no SLA and no queue — a report that
 * disappears. So the catalogue verifies at construction that every {@link ReportReason} has an entry, and
 * refuses to start if one does not. That is the same reasoning as
 * {@code EndpointAuthorizationCoverage}: a process that will not boot cannot be worked around.
 */
@Component
public class PolicyCatalogue {

    private static final Logger log = LoggerFactory.getLogger(PolicyCatalogue.class);

    private final PolicyRepository policies;
    private final ObjectMapper objectMapper;

    /**
     * The in-force policy, parsed.
     *
     * <p>An {@code AtomicReference} rather than a plain field because a policy revision can be applied at
     * runtime by an operator, and the swap has to be visible to every request thread at once. A torn read
     * here would mean two concurrent reports judged by different policies.
     */
    private final AtomicReference<Policy> current = new AtomicReference<>();

    /** Historical versions, loaded on demand and never evicted — an old policy is immutable. */
    private final Map<Integer, Policy> byVersion = new HashMap<>();

    public PolicyCatalogue(PolicyRepository policies, ObjectMapper objectMapper) {
        this.policies = policies;
        this.objectMapper = objectMapper;
    }

    /**
     * Loads and validates the policy at startup, so the process refuses to run without one.
     *
     * <p>{@link ApplicationReadyEvent} rather than {@code @PostConstruct}, matching
     * {@code EndpointAuthorizationCoverage} and {@code StartupSafetyValidator}: the repository is not usable
     * until the persistence context is up, and the failure message is the last thing in the log rather than
     * buried in a bean-creation stack.
     *
     * <p>Doing this eagerly rather than on first use is the difference between the check being real and being
     * decorative. Lazily, a missing taxonomy entry surfaces the first time somebody files a report with that
     * reason — in production, to a user, as a 500 — and the deploy that introduced it looked healthy.
     */
    @org.springframework.context.event.EventListener(ApplicationReadyEvent.class)
    public void verifyAtStartup() {
        load();
    }

    /**
     * Loads and validates the in-force policy.
     *
     * <p>Deliberately not in the constructor: the repository is not usable until the persistence context is
     * up, and a constructor that queried would make bean ordering load-bearing. Called from
     * {@link #inForce()} on first use and by the startup check.
     */
    public synchronized void load() {
        PolicyEntity entity = policies.findInForce()
                .orElseThrow(() -> new IllegalStateException(
                        "No moderation policy is in force. V1011 seeds version 1; a database without it "
                                + "cannot triage a report, so reports would be accepted and never routed."));

        Policy policy = parse(entity);
        verifyEveryReasonIsCovered(policy);
        current.set(policy);
        byVersion.put(policy.version(), policy);

        log.info("Moderation policy version {} loaded: {} reason(s), {} triage weight(s)",
                policy.version(), policy.reasons().size(), policy.triageWeights().size());
    }

    /** The policy a new case is judged by. */
    public Policy inForce() {
        Policy policy = current.get();
        if (policy == null) {
            load();
            policy = current.get();
        }
        return policy;
    }

    /**
     * A specific historical version, for judging an appeal.
     *
     * @throws IllegalStateException when the version does not exist. Not an {@link Optional}: an appeal
     *         against a decision that cited a version we cannot find is not something to handle gracefully,
     *         it is a data-integrity failure that needs a person
     */
    public synchronized Policy version(int version) {
        Policy cached = byVersion.get(version);
        if (cached != null) {
            return cached;
        }
        Policy policy = policies.findById(version)
                .map(this::parse)
                .orElseThrow(() -> new IllegalStateException(
                        "Moderation policy version " + version + " does not exist, but a decision cites it"));
        byVersion.put(version, policy);
        return policy;
    }

    // ------------------------------------------------------------------ parsing

    private Policy parse(PolicyEntity entity) {
        try {
            JsonNode taxonomy = objectMapper.readTree(entity.getTaxonomy());
            JsonNode weights = objectMapper.readTree(entity.getTriageWeights());

            Map<ReportReason, ReasonPolicy> reasons = new EnumMap<>(ReportReason.class);
            taxonomy.fields().forEachRemaining(field -> ReportReason.parse(field.getKey())
                    .ifPresentOrElse(
                            reason -> reasons.put(reason, parseReason(reason, field.getValue())),
                            // A taxonomy key with no matching enum constant is a policy row written for a
                            // newer build. Logged rather than fatal: an extra entry is inert, whereas a
                            // *missing* one is a report that goes nowhere, which is checked separately.
                            () -> log.warn("Policy version {} has taxonomy key '{}' with no ReportReason "
                                            + "constant; it will never be selected",
                                    entity.getVersion(), field.getKey())));

            Map<String, Integer> triageWeights = new HashMap<>();
            weights.fields().forEachRemaining(field ->
                    triageWeights.put(field.getKey(), field.getValue().asInt()));

            return new Policy(
                    entity.getVersion(),
                    entity.getEffectiveFrom(),
                    entity.getEffectiveTo(),
                    Map.copyOf(reasons),
                    Map.copyOf(triageWeights));

        } catch (Exception e) {
            throw new IllegalStateException(
                    "Moderation policy version " + entity.getVersion() + " could not be parsed", e);
        }
    }

    private static ReasonPolicy parseReason(ReportReason reason, JsonNode node) {
        int severity = node.path("severity").asInt(2);
        int slaMinutes = node.path("slaMinutes").asInt(2880);
        String autoAction = node.path("autoAction").isNull() ? null : node.path("autoAction").asText(null);
        String escalation = node.path("escalation").isNull() ? null : node.path("escalation").asText(null);

        return new ReasonPolicy(
                reason,
                Math.max(1, Math.min(5, severity)),
                Duration.ofMinutes(Math.max(1, slaMinutes)),
                autoAction,
                escalation);
    }

    /**
     * Refuses a policy that does not cover every reason a client can send.
     *
     * <p>The failure this prevents is the quietest possible one: a reason with no entry produces a case with
     * no severity and no queue, so the report is accepted with a 201 and then never appears in front of
     * anybody. The reporter believes they reported it.
     */
    private static void verifyEveryReasonIsCovered(Policy policy) {
        var missing = java.util.Arrays.stream(ReportReason.values())
                .filter(reason -> !policy.reasons().containsKey(reason))
                .map(Enum::name)
                .toList();
        if (!missing.isEmpty()) {
            throw new IllegalStateException(
                    "Moderation policy version %d has no taxonomy entry for %d reason(s): %s. A report with "
                            .formatted(policy.version(), missing.size(), String.join(", ", missing))
                            + "one of these reasons would be accepted and routed to no queue.");
        }
    }

    // ------------------------------------------------------------------ types

    /**
     * One parsed policy version.
     *
     * @param triageWeights signal name to weight. {@code reporterAbuseSignal} is negative, because mass
     *                      false reporting must not become a way to move a target up the queue
     */
    public record Policy(
            int version,
            Instant effectiveFrom,
            Instant effectiveTo,
            Map<ReportReason, ReasonPolicy> reasons,
            Map<String, Integer> triageWeights
    ) {

        public ReasonPolicy of(ReportReason reason) {
            ReasonPolicy policy = reasons.get(reason);
            if (policy == null) {
                // Unreachable while verifyEveryReasonIsCovered passes at startup. Kept because
                // "unreachable" and "impossible" differ, and the safe default is the strictest routing
                // rather than a null that becomes a NullPointerException three frames later.
                return new ReasonPolicy(reason, 5, Duration.ofMinutes(15), null, "CRITICAL_QUEUE");
            }
            return policy;
        }

        public int weight(String signal) {
            return triageWeights.getOrDefault(signal, 0);
        }
    }

    /**
     * What one reason currently means.
     *
     * @param autoAction  a containment action applied before review, or null. Containment is not a decision:
     *                    {@code PENDING_REVIEW} hides content while a human looks and is reversible without a
     *                    strike
     * @param escalation  a named routing override, or null for severity-based routing
     */
    public record ReasonPolicy(
            ReportReason reason,
            int severity,
            Duration sla,
            String autoAction,
            String escalation
    ) {

        /**
         * The queue this reason routes to.
         *
         * <p>An explicit {@code escalation} wins over severity, because the reasons that carry one need a
         * specialist rather than a fast generalist: an intellectual-property claim is severity 2 and still
         * belongs with legal, and an underage-user report is severity 5 and belongs with minor safety rather
         * than in the general critical queue.
         */
        public String queueName() {
            if (escalation != null) {
                return switch (escalation) {
                    case "IMMEDIATE", "CRITICAL_QUEUE" -> "SEV_CRITICAL";
                    case "MINOR_SAFETY" -> "MINOR_SAFETY";
                    case "IP_LEGAL" -> "IP_LEGAL";
                    case "LEGAL_ORDERS" -> "LEGAL_ORDERS";
                    case "ACCOUNT_SECURITY" -> "ACCOUNT_SECURITY";
                    case "COMMUNITY_FIRST" -> "COMMUNITY_ESCALATION";
                    default -> severityQueue();
                };
            }
            return severityQueue();
        }

        private String severityQueue() {
            return switch (severity) {
                case 5 -> "SEV_CRITICAL";
                case 4 -> "SEV_HIGH";
                case 3 -> "SEV_STANDARD";
                default -> "SEV_LOW";
            };
        }

        /** Whether containment should be applied before a human sees the case. */
        public Optional<String> containment() {
            return Optional.ofNullable(autoAction);
        }
    }
}
