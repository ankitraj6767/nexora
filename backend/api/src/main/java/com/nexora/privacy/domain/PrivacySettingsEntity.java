package com.nexora.privacy.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.Instant;
import java.util.UUID;

/**
 * One account's stored privacy settings.
 *
 * <h2>Why JSONB rather than 30 columns</h2>
 * The catalogue changes. A column per setting means a migration per product decision, and — worse — a
 * migration that has to choose a backfill value for every existing account, which is precisely the
 * moment a default silently overwrites somebody's intent. JSONB plus {@code explicit_keys} makes adding a
 * setting a code change with no migration and no backfill: absent means "follows the current default",
 * and that is a meaningful, correct state rather than a gap.
 *
 * <p>The cost is that you cannot index an arbitrary key. That is paid for with generated columns for the
 * four settings that actually appear in query predicates (sitemap generation, recommendation candidate
 * filtering). Those are read-only here — PostgreSQL computes them, and Hibernate must never try to write
 * them.
 */
@Entity
@Table(name = "privacy_settings")
public class PrivacySettingsEntity {

    @Id
    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    /** The full settings document. Held as a string because the domain owns the parsing. */
    @Column(name = "settings", nullable = false, columnDefinition = "jsonb")
    @JdbcTypeCode(SqlTypes.JSON)
    private String settings;

    /**
     * Keys the user explicitly chose.
     *
     * <p>The mechanism that makes changing a default safe: a key listed here keeps its value forever, a
     * key not listed here moves with the default ({@code PRIVACY_MODEL.md} §2.4).
     */
    @Column(name = "explicit_keys", nullable = false, columnDefinition = "text[]")
    @JdbcTypeCode(SqlTypes.ARRAY)
    private String[] explicitKeys = new String[0];

    @Column(name = "version", nullable = false)
    private int version = 1;

    @Column(name = "updated_at", nullable = false, insertable = false, updatable = false)
    private Instant updatedAt;

    // ---- generated columns. PostgreSQL computes these; Hibernate must never write them. ----

    @Column(name = "profile_visibility", length = 24, insertable = false, updatable = false)
    private String profileVisibility;

    @Column(name = "profile_searchability", length = 24, insertable = false, updatable = false)
    private String profileSearchability;

    @Column(name = "search_engine_indexing", insertable = false, updatable = false)
    private Boolean searchEngineIndexing;

    @Column(name = "suggest_to_others", insertable = false, updatable = false)
    private Boolean suggestToOthers;

    @Column(name = "personalised_recommendations", insertable = false, updatable = false)
    private Boolean personalisedRecommendations;

    @Column(name = "analytics_telemetry", insertable = false, updatable = false)
    private Boolean analyticsTelemetry;

    protected PrivacySettingsEntity() {
        // JPA
    }

    public PrivacySettingsEntity(UUID userId, String settings, String[] explicitKeys) {
        this.userId = userId;
        this.settings = settings;
        this.explicitKeys = explicitKeys == null ? new String[0] : explicitKeys.clone();
    }

    public void replace(String newSettings, String[] newExplicitKeys) {
        this.settings = newSettings;
        this.explicitKeys = newExplicitKeys == null ? new String[0] : newExplicitKeys.clone();
    }

    public UUID getUserId() {
        return userId;
    }

    public String getSettings() {
        return settings;
    }

    public String[] getExplicitKeys() {
        return explicitKeys.clone();
    }

    public int getVersion() {
        return version;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    public String getProfileVisibility() {
        return profileVisibility;
    }

    public Boolean getSearchEngineIndexing() {
        return searchEngineIndexing;
    }

    /** Never prints the settings document: it describes exactly what this person wants kept private. */
    @Override
    public String toString() {
        return "PrivacySettingsEntity[userId=%s, version=%d, explicitKeys=%d]"
                .formatted(userId, version, explicitKeys.length);
    }
}
