package com.nexora.featureflags.domain;

import com.nexora.featureflags.api.FlagAutomation;
import com.nexora.featureflags.api.FlagDefinition;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Implements {@link FlagAutomation}: the guardrail's off switch.
 *
 * <h2>The system principal</h2>
 * {@code AuditRecorder.Entry} takes a {@link NexoraPrincipal}, so the automated actor is one: the reserved id, no
 * roles, no session. Known gap, recorded rather than papered over: {@code security.AuditWriter} derives
 * {@code actor_type} from {@code isStaff()} and so writes {@code USER} for this principal, although the column's
 * check constraint and {@code MODERATION_SYSTEM.md} §12 provide {@code SYSTEM}. The reserved id, the
 * {@code featureflags.flag.auto-disabled} action and the rule name in the justification are what identify the row
 * as automated until {@code AuditWriter} maps the reserved id to {@code SYSTEM}.
 */
@Service
public class FlagAutomationService implements FlagAutomation {

    private static final Logger log = LoggerFactory.getLogger(FlagAutomationService.class);

    static final UUID SYSTEM_ACTOR = UUID.fromString(SYSTEM_ACTOR_ID);

    private final FeatureFlagService flags;
    private final AuditRecorder audit;

    public FlagAutomationService(FeatureFlagService flags, AuditRecorder audit) {
        this.flags = flags;
        this.audit = audit;
    }

    @Override
    public Optional<FlagState> state(String flagKey) {
        try {
            return flags.definition(flagKey).map(FlagAutomationService::stateOf);
        } catch (RuntimeException e) {
            log.warn("Could not read flag {} for a guardrail: {}", flagKey, e.getMessage());
            return Optional.empty();
        }
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean disableAutomatically(String flagKey, String rule, String reason, Map<String, Object> evidence) {
        FlagDefinition existing = flags.definition(flagKey).orElse(null);
        if (existing == null || !existing.enabled()) {
            return false;
        }
        if (existing.isOperationalSwitch()) {
            // A guardrail never pulls a kill switch: that is an incident decision for a person, and an experiment
            // guardrail misconfigured onto one would be an outage with an audit trail.
            log.warn("Refusing automated disable of kill switch {} requested by rule {}", flagKey, rule);
            return false;
        }

        // updated_by stays null: it is an account reference, and the system actor is not an account.
        boolean updated = flags.updateRollout(flagKey, false, existing.rolloutPercent(), null);
        if (!updated) {
            return false;
        }

        Map<String, Object> before = new LinkedHashMap<>();
        before.put("key", flagKey);
        before.put("enabled", true);
        before.put("rolloutPercent", existing.rolloutPercent());
        Map<String, Object> after = new LinkedHashMap<>();
        after.put("key", flagKey);
        after.put("enabled", false);
        after.put("rolloutPercent", existing.rolloutPercent());
        after.put("rule", rule);
        if (evidence != null) {
            after.put("evidence", new LinkedHashMap<>(evidence));
        }
        // Fails the transaction when the row cannot be written, so the flag does not change unaudited.
        audit.record(AuditRecorder.Entry.write(systemPrincipal(), "featureflags.flag.auto-disabled",
                "FEATURE_FLAG", null, null, truncate(rule + ": " + reason), before, after));

        // Before commit, so a cache that cannot be invalidated fails the change like an operator's write does.
        flags.invalidate();
        // And after commit, because another instance may reload the old definition between the first eviction and
        // the commit and cache it for a full TTL.
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    try {
                        flags.invalidate();
                    } catch (RuntimeException e) {
                        log.error("Flag {} was disabled but the post-commit cache eviction failed; other instances "
                                + "may serve the old value until the cache TTL: {}", flagKey, e.getMessage());
                    }
                }
            });
        }
        log.warn("Flag '{}' disabled automatically by rule {}: {}", flagKey, rule, reason);
        return true;
    }

    /** The automated actor. No roles, no permissions, no session: it can do nothing through any route. */
    static NexoraPrincipal systemPrincipal() {
        return new NexoraPrincipal(SYSTEM_ACTOR, null, Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T0,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, null, null);
    }

    private static FlagState stateOf(FlagDefinition definition) {
        return new FlagState(definition.key(), definition.type().name(), definition.enabled(),
                definition.rolloutPercent());
    }

    private static String truncate(String value) {
        return value.length() <= 480 ? value : value.substring(0, 480);
    }
}
