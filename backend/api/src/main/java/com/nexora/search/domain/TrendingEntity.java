package com.nexora.search.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A trending term, as computed by {@code TrendingWorker}.
 *
 * <h2>Velocity, not volume</h2>
 * The distinction is the entire point of a trending list. A term that is always popular is not trending —
 * on any social platform the highest-volume terms are the permanent ones, and a list ordered by volume shows
 * the same words every day and is worth nothing. So the ordering key is {@link #velocity}: how much more the
 * term is being used now than it usually is.
 *
 * <p>Rows are <b>replaced</b> on each computation rather than accumulated. A trending list is a snapshot of
 * a moment; keeping history here would mean every read had to find the newest generation first, which is a
 * join on a table whose only job is to be read cheaply. History belongs in analytics.
 */
@Entity
@Table(name = "search_trending")
public class TrendingEntity {

    public enum Scope {
        GLOBAL, COUNTRY
    }

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "scope", nullable = false, length = 16)
    private String scope = Scope.GLOBAL.name();

    @Column(name = "country_code", length = 2)
    private String countryCode;

    @Column(name = "term", nullable = false, length = 200)
    private String term;

    @Column(name = "entity_type", length = 24)
    private String entityType;

    @Column(name = "entity_id")
    private UUID entityId;

    @Column(name = "volume", nullable = false)
    private int volume;

    /** Rate of change, not raw volume. See the class comment. */
    @Column(name = "velocity", nullable = false)
    private float velocity;

    @Column(name = "computed_at", nullable = false)
    private Instant computedAt;

    protected TrendingEntity() {
        // JPA
    }

    public TrendingEntity(UUID id, Scope scope, String countryCode, String term,
                          String entityType, UUID entityId, int volume, float velocity,
                          Instant computedAt) {
        this.id = id;
        this.scope = scope.name();
        this.countryCode = countryCode;
        this.term = term;
        this.entityType = entityType;
        this.entityId = entityId;
        this.volume = volume;
        this.velocity = velocity;
        this.computedAt = computedAt;
    }

    public UUID getId() {
        return id;
    }

    public Scope getScope() {
        return Scope.valueOf(scope);
    }

    public String getCountryCode() {
        return countryCode;
    }

    public String getTerm() {
        return term;
    }

    public String getEntityType() {
        return entityType;
    }

    public UUID getEntityId() {
        return entityId;
    }

    public int getVolume() {
        return volume;
    }

    public float getVelocity() {
        return velocity;
    }

    public Instant getComputedAt() {
        return computedAt;
    }

    @Override
    public String toString() {
        return "TrendingEntity[term=%s, scope=%s, volume=%d, velocity=%.2f]"
                .formatted(term, scope, volume, velocity);
    }
}
