package com.nexora.moderation.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

/**
 * A strike against an account. Weighted and decaying.
 *
 * <h2>Thresholds recommend; they never decide</h2>
 * Crossing a strike total does not suspend anybody. It raises the account in a queue and it shows up in the
 * reviewer's context, and a human still has to open a case and choose an action. That is the difference
 * between a system that enforces policy and one that enforces arithmetic — and the arithmetic is wrong often
 * enough (mass false reporting, a brigading campaign, a mistaken removal that has not been appealed yet) that
 * automating the last step would produce bans nobody chose.
 *
 * <h2>Decay is computed, not stored</h2>
 * {@link #effectiveWeightAt} derives the current weight from {@code issuedAt}, {@code expiresAt} and
 * severity. {@link #state} is materialised only so queries can filter cheaply. The reason is that a stored
 * weight depends on a job having run: miss the decay job for a week and every account carries a heavier
 * history than it should, silently. A computed weight is correct even if nothing has run at all.
 *
 * <h2>{@code EXPUNGED} is not {@code EXPIRED}</h2>
 * A successful appeal expunges: the strike leaves the count <em>and</em> the account's visible history. An
 * expired strike is one we correctly issued and that has aged out. Collapsing the two would mean a person
 * who was wrongly penalised still sees the penalty in their own history, described as expired — which reads
 * as "we were right, it just doesn't count any more".
 */
@Entity
@Table(name = "moderation_strike")
public class StrikeEntity {

    public enum State {
        ACTIVE, EXPIRED,
        /** Removed by a successful appeal: gone from the count and from the visible history. */
        EXPUNGED
    }

    /**
     * How long a strike lasts, by severity.
     *
     * <p>Longer for more serious violations, and none of them permanent. A permanent strike is a permanent
     * ban imposed gradually, and if an account deserves that it should be a decision somebody made rather
     * than an accumulation nobody reviewed.
     */
    private static Duration lifetimeFor(int severity) {
        return switch (severity) {
            case 5 -> Duration.ofDays(365);
            case 4 -> Duration.ofDays(180);
            case 3 -> Duration.ofDays(90);
            case 2 -> Duration.ofDays(60);
            default -> Duration.ofDays(30);
        };
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "decision_id", updatable = false)
    private UUID decisionId;

    @Column(name = "severity", nullable = false, updatable = false)
    private short severity;

    @Column(name = "weight", nullable = false, updatable = false)
    private short weight;

    @Column(name = "issued_at", nullable = false, updatable = false)
    private Instant issuedAt;

    @Column(name = "expires_at", nullable = false, updatable = false)
    private Instant expiresAt;

    @Column(name = "state", nullable = false, length = 16)
    private String state = State.ACTIVE.name();

    @Column(name = "expunged_at")
    private Instant expungedAt;

    @Column(name = "adjusted_by")
    private UUID adjustedBy;

    @Column(name = "adjust_note", length = 500)
    private String adjustNote;

    protected StrikeEntity() {
        // JPA
    }

    private StrikeEntity(UUID id, UUID userId, UUID decisionId, int severity, int weight,
                         Instant issuedAt, Instant expiresAt) {
        this.id = id;
        this.userId = userId;
        this.decisionId = decisionId;
        this.severity = (short) severity;
        this.weight = (short) weight;
        this.issuedAt = issuedAt;
        this.expiresAt = expiresAt;
        this.state = State.ACTIVE.name();
    }

    public static StrikeEntity issue(UUID id, UUID userId, UUID decisionId, int severity,
                                     int weight, Instant now) {
        int boundedSeverity = Math.max(1, Math.min(5, severity));
        return new StrikeEntity(
                id, userId, decisionId, boundedSeverity,
                Math.max(0, Math.min(4, weight)),
                now,
                now.plus(lifetimeFor(boundedSeverity)));
    }

    /**
     * The weight this strike contributes right now.
     *
     * <p>Linear decay over the strike's lifetime rather than a cliff at expiry. A cliff means an account is
     * one day away from a clean record and then instantly has one, which makes the number jumpy and makes
     * "you are close to a suspension" impossible to say honestly. Linear decay means recent behaviour weighs
     * more than old behaviour, which is what a strike system is trying to express.
     */
    public double effectiveWeightAt(Instant when) {
        if (State.EXPUNGED.name().equals(state)) {
            return 0.0;
        }
        if (!when.isBefore(expiresAt)) {
            return 0.0;
        }
        long total = Duration.between(issuedAt, expiresAt).toSeconds();
        if (total <= 0) {
            return 0.0;
        }
        long elapsed = Duration.between(issuedAt, when).toSeconds();
        double remaining = 1.0 - ((double) Math.max(0, elapsed) / total);
        return weight * Math.max(0.0, remaining);
    }

    /** Materialises expiry so the {@code state = 'ACTIVE'} index stays a useful filter. */
    public void markExpired() {
        if (State.ACTIVE.name().equals(state)) {
            this.state = State.EXPIRED.name();
        }
    }

    /** Removes the strike entirely, on a successful appeal. */
    public void expunge(UUID actorId, String note, Instant now) {
        this.state = State.EXPUNGED.name();
        this.expungedAt = now;
        this.adjustedBy = actorId;
        this.adjustNote = note;
    }

    public boolean isActive() {
        return State.ACTIVE.name().equals(state);
    }

    public boolean isExpunged() {
        return State.EXPUNGED.name().equals(state);
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public UUID getDecisionId() {
        return decisionId;
    }

    public int getSeverity() {
        return severity;
    }

    public int getWeight() {
        return weight;
    }

    public Instant getIssuedAt() {
        return issuedAt;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    public State getState() {
        return State.valueOf(state);
    }

    @Override
    public String toString() {
        return "StrikeEntity[id=%s, user=%s, sev=%d, weight=%d, state=%s]"
                .formatted(id, userId, severity, weight, state);
    }
}
