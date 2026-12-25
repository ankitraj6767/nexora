package com.nexora.security.domain;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.AccountStanding;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.NexoraPrincipal.TrustLevel;
import com.nexora.platform.security.PrincipalLoader;
import com.nexora.platform.security.RiskScores;
import com.nexora.platform.security.TrustLevelSource;
import com.nexora.platform.security.audit.AuditRecorder;
import com.nexora.platform.security.signal.SignalType;
import com.nexora.security.infrastructure.AccountRiskStore;
import com.nexora.security.infrastructure.SecuritySignalStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Computed account risk: scoring, the persisted assessment, staff overrides, and the two read ports the rest of
 * the platform uses ({@link TrustLevelSource} for the principal, {@link RiskScores} for feed and triage).
 *
 * <h2>Reads are fail-safe</h2>
 * Both read ports swallow every failure and answer "no assessment", which the callers turn into the pre-scoring
 * behaviour ({@code T1}; no penalty). A risk-store outage degrades ranking and trust decisions to their defaults;
 * it never refuses authentication and never fails a feed.
 *
 * <h2>When a level changes</h2>
 * The account's cached principal is invalidated so the new level applies to the next request rather than after the
 * principal cache's TTL.
 */
@Service
public class AccountRiskService implements TrustLevelSource, RiskScores {

    private static final Logger log = LoggerFactory.getLogger(AccountRiskService.class);

    /** The longest a staff override may run. A permanent manual trust decision is one nobody revisits. */
    public static final Duration MAX_OVERRIDE = Duration.ofDays(90);

    private static final TypeReference<List<RiskScorer.Factor>> FACTORS = new TypeReference<>() {
    };

    private final AccountRiskStore store;
    private final SecuritySignalStore signals;
    private final AccountStanding standing;
    private final AccountDirectory accounts;
    private final PrincipalLoader principals;
    private final AuditRecorder audit;
    private final RiskProperties config;
    private final RiskScorer scorer;
    private final ObjectMapper json;
    private final Clock clock;

    public AccountRiskService(AccountRiskStore store,
                              SecuritySignalStore signals,
                              AccountStanding standing,
                              AccountDirectory accounts,
                              PrincipalLoader principals,
                              AuditRecorder audit,
                              RiskProperties config,
                              ObjectMapper json,
                              Clock clock) {
        this.store = store;
        this.signals = signals;
        this.standing = standing;
        this.accounts = accounts;
        this.principals = principals;
        this.audit = audit;
        this.config = config;
        this.scorer = new RiskScorer(config);
        this.json = json;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ read ports

    @Override
    public Optional<TrustLevel> trustLevelFor(UUID userId) {
        try {
            Instant now = clock.instant();
            Optional<AccountRiskStore.OverrideRow> override = store.liveOverride(userId, now);
            if (override.isPresent()) {
                return Optional.of(TrustLevel.valueOf(override.get().trustLevel()));
            }
            return store.find(userId)
                    .filter(row -> row.computedAt() != null)
                    .map(row -> TrustLevel.valueOf(row.trustLevel()));
        } catch (RuntimeException e) {
            log.warn("Trust level read failed for {}; the loader will use its default: {}", userId, e.getMessage());
            return Optional.empty();
        }
    }

    @Override
    public Map<UUID, Double> riskOf(Collection<UUID> userIds) {
        if (userIds == null || userIds.isEmpty()) {
            return Map.of();
        }
        try {
            Map<UUID, Double> out = new HashMap<>();
            store.scores(userIds).forEach((id, score) -> out.put(id, Math.clamp(score / 100.0, 0.0, 1.0)));
            return out;
        } catch (RuntimeException e) {
            log.warn("Risk score batch read failed for {} account(s): {}", userIds.size(), e.getMessage());
            return Map.of();
        }
    }

    // ------------------------------------------------------------------ scoring

    /** Recomputes and stores one account's assessment. Invalidates the cached principal when the level moved. */
    @Transactional
    public RiskScorer.Assessment recompute(UUID userId) {
        Instant now = clock.instant();
        List<RiskScorer.SignalEvidence> evidence = new ArrayList<>();
        int signalCount = 0;
        for (SecuritySignalStore.AccountSignal row : signals.recentForAccount(userId, now.minus(config.window()))) {
            if ("DISMISSED".equals(row.status())) {
                // A human looked at it and said it was not abuse. It stays on the record, and stops counting.
                continue;
            }
            SignalType type;
            try {
                type = SignalType.valueOf(row.type());
            } catch (IllegalArgumentException newerRelease) {
                continue;
            }
            evidence.add(new RiskScorer.SignalEvidence(type, row.score(), row.occurrences()));
            signalCount++;
        }
        AccountStanding.Standing moderation = standingOf(userId);
        Duration age = accounts.createdAt(userId).map(created -> Duration.between(created, now)).orElse(null);

        RiskScorer.Assessment assessment = scorer.assess(new RiskScorer.Input(
                evidence, moderation.activeStrikeWeight(), moderation.upheldDecisions90d(), age));

        String previous = store.find(userId).filter(r -> r.computedAt() != null).map(AccountRiskStore.RiskRow::trustLevel)
                .orElse(null);
        store.save(userId, assessment.score(), assessment.trustLevel().name(), toJson(assessment.factors()),
                signalCount, now);
        if (!assessment.trustLevel().name().equals(previous)) {
            invalidatePrincipal(userId);
            if (previous != null) {
                log.info("Account {} trust level {} -> {} (score {})", userId, previous,
                        assessment.trustLevel(), assessment.score());
            }
        }
        return assessment;
    }

    /** The breakdown the staff review screen shows. Computes on read when there is no stored assessment yet. */
    @Transactional
    public RiskView view(UUID userId) {
        if (accounts.findById(userId).isEmpty()) {
            throw NexoraException.notFound(ErrorCode.USER_NOT_FOUND);
        }
        Optional<AccountRiskStore.RiskRow> row = store.find(userId).filter(r -> r.computedAt() != null);
        if (row.isEmpty()) {
            recompute(userId);
            row = store.find(userId).filter(r -> r.computedAt() != null);
        }
        AccountRiskStore.RiskRow stored = row.orElseThrow(() -> new NexoraException(ErrorCode.INTERNAL_ERROR));
        String level = stored.trustLevel();
        Optional<AccountRiskStore.OverrideRow> override = store.liveOverride(userId, clock.instant());
        String effective = override.map(AccountRiskStore.OverrideRow::trustLevel).orElse(level);
        return new RiskView(userId, stored.score(), level, effective, fromJson(stored.breakdownJson()),
                stored.signalCount(), stored.stale(), stored.computedAt(),
                override.map(o -> new OverrideView(o.trustLevel(), o.reason(), o.setBy(), o.createdAt(),
                        o.expiresAt(), o.previousLevel())).orElse(null),
                thresholds());
    }

    // ------------------------------------------------------------------ overrides

    /**
     * Pins an account's trust level until {@code expiresAt}.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for a missing or out-of-range expiry,
     *         {@code USER_NOT_FOUND}, {@code FORBIDDEN} for one's own account
     */
    @Transactional
    public RiskView override(NexoraPrincipal actor, UUID userId, TrustLevel level, Instant expiresAt, String reason) {
        if (actor.userId().equals(userId)) {
            // Raising one's own trust is exactly the power this permission must not confer.
            throw new NexoraException(ErrorCode.FORBIDDEN, "You can't change your own trust level.");
        }
        AccountDirectory.Account account = accounts.findById(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        if (level == null) {
            throw NexoraException.validation("trustLevel", "REQUIRED", "Choose a trust level.");
        }
        if (account.staff() && level == TrustLevel.TR) {
            // Not forbidden in principle, but a staff account under suspicion is a security incident, not a
            // trust-level change; the session and role controls are the right tools.
            log.warn("Trust override TR applied to staff account {} by {}", userId, actor.userId());
        }
        // Staff writes and clears use one per-account transaction lock, including the first override.
        store.lockOverride(userId);
        Instant now = clock.instant();
        if (expiresAt == null || !expiresAt.isAfter(now)) {
            throw NexoraException.validation("expiresAt", "IN_THE_PAST", "An override needs an expiry in the future.");
        }
        if (expiresAt.isAfter(now.plus(MAX_OVERRIDE))) {
            throw NexoraException.validation("expiresAt", "TOO_FAR",
                    "An override can run for at most %d days.".formatted(MAX_OVERRIDE.toDays()));
        }
        // The fail-safe principal read deliberately swallows errors; an audit before-state must not.
        String previous = store.liveOverride(userId, now).map(AccountRiskStore.OverrideRow::trustLevel)
                .orElseGet(() -> store.find(userId).filter(row -> row.computedAt() != null)
                        .map(AccountRiskStore.RiskRow::trustLevel).orElse(TrustLevel.T1.name()));
        store.upsertOverride(userId, level.name(), reason, actor.userId(), now, expiresAt, previous);

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("trustLevel", level.name());
        after.put("expiresAt", expiresAt.toString());
        audit.record(AuditRecorder.Entry.write(actor, "security.trust-level.overridden", "USER", userId, userId,
                reason, Map.of("trustLevel", previous), after));
        invalidateAfterCommit(userId);
        log.warn("Trust level of {} overridden to {} by {} until {}", userId, level, actor.userId(), expiresAt);
        return view(userId);
    }

    /** Removes an override. 404 when there is none. */
    @Transactional
    public RiskView clearOverride(NexoraPrincipal actor, UUID userId, String reason) {
        store.lockOverride(userId);
        Optional<AccountRiskStore.OverrideRow> live = store.liveOverride(userId, clock.instant());
        if (!store.deleteOverride(userId)) {
            throw NexoraException.notFound(ErrorCode.NOT_FOUND);
        }
        audit.record(AuditRecorder.Entry.write(actor, "security.trust-level.override-cleared", "USER", userId,
                userId, reason,
                Map.of("trustLevel", live.map(AccountRiskStore.OverrideRow::trustLevel).orElse("EXPIRED")),
                Map.of("trustLevel", "COMPUTED")));
        invalidateAfterCommit(userId);
        return view(userId);
    }

    /** Refreshes principals whose override lapsed and deletes the lapsed rows. Called by the worker. */
    @Transactional
    public int expireOverrides(int limit) {
        Instant cutoff = clock.instant();
        List<UUID> expired = store.expiredOverrides(cutoff, limit);
        int removed = 0;
        for (UUID userId : expired) {
            // The worker query is a hint. The current row must still be expired at the same cutoff;
            // a newly renewed override is not ours to remove.
            if (store.deleteExpiredOverride(userId, cutoff)) {
                removed++;
                invalidateAfterCommit(userId);
            }
        }
        return removed;
    }

    public Thresholds thresholds() {
        RiskProperties.Thresholds t = config.thresholds();
        return new Thresholds(t.restricted(), t.low(), t.t2MaxScore(), t.t3MaxScore());
    }

    private AccountStanding.Standing standingOf(UUID userId) {
        try {
            return standing.standingOf(userId);
        } catch (RuntimeException e) {
            log.warn("Moderation standing unavailable for {}; scoring without it: {}", userId, e.getMessage());
            return AccountStanding.Standing.CLEAN;
        }
    }

    /** Evict only after a successful override transaction, so a concurrent reader cannot refill
     * the cache with the pre-commit value in the meantime. Rollback must not publish a change. */
    private void invalidateAfterCommit(UUID userId) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    invalidatePrincipal(userId);
                }
            });
        } else {
            invalidatePrincipal(userId);
        }
    }

    private void invalidatePrincipal(UUID userId) {
        try {
            principals.invalidate(userId);
        } catch (RuntimeException e) {
            log.debug("Principal cache invalidation failed for {}: {}", userId, e.getMessage());
        }
    }

    private String toJson(List<RiskScorer.Factor> factors) {
        try {
            return json.writeValueAsString(factors);
        } catch (JsonProcessingException e) {
            return "[]";
        }
    }

    private List<RiskScorer.Factor> fromJson(String raw) {
        if (raw == null || raw.isBlank()) {
            return List.of();
        }
        try {
            return json.readValue(raw, FACTORS);
        } catch (JsonProcessingException e) {
            return List.of();
        }
    }

    // ------------------------------------------------------------------ types

    /**
     * @param computedLevel  what the score earns
     * @param effectiveLevel what the account actually gets: the override while one is live, else the computed level.
     *                       The principal additionally forces {@code T0} for any account that is not ACTIVE
     */
    public record RiskView(UUID userId, int score, String computedLevel, String effectiveLevel,
                           List<RiskScorer.Factor> factors, int signalCount, boolean stale, Instant computedAt,
                           OverrideView override, Thresholds thresholds) {
    }

    public record OverrideView(String trustLevel, String reason, UUID setBy, Instant createdAt, Instant expiresAt,
                               String previousLevel) {
    }

    public record Thresholds(int restricted, int low, int t2MaxScore, int t3MaxScore) {
    }
}
