package com.nexora.moderation.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * A version of the content policy.
 *
 * <h2>Why the taxonomy is data rather than an enum</h2>
 * A reason's severity, SLA and escalation route are operational decisions that change without a code
 * change — a market opens, a category turns out to be misrouted, an SLA proves unachievable. Holding them
 * in {@code jsonb} means a policy revision is an insert.
 *
 * <p>More importantly, it means a decision can cite <b>the version in force when the content was
 * posted</b>. That is what stops a tightening applying retroactively: if severities lived in an enum,
 * yesterday's post would be judged by today's rules, and an appeal against a decision made under the old
 * policy would have nothing to be judged against.
 *
 * <p>The reason keys themselves <em>are</em> mirrored as a Java enum ({@link ReportReason}), because a
 * client needs a closed set to render a report form and a typo in a reason string must be a compile error
 * rather than a case that lands in no queue. The enum is the vocabulary; this table is what each word
 * currently means.
 */
@Entity
@Table(name = "moderation_policy")
public class PolicyEntity {

    @Id
    @Column(name = "version", nullable = false, updatable = false)
    private Integer version;

    @Column(name = "effective_from", nullable = false)
    private Instant effectiveFrom;

    @Column(name = "effective_to")
    private Instant effectiveTo;

    /**
     * {@code reason -> {severity, slaMinutes, autoAction, escalation}}.
     *
     * <p>Mapped as a {@code String} rather than through a JSON type. Hibernate can map {@code jsonb} to a
     * bound object, and doing so here would put the parsed shape in the entity — which means a policy
     * revision that adds a field breaks deserialisation at boot for every historical row. A string plus an
     * explicit parse in {@link PolicyCatalogue} keeps old versions readable.
     */
    @Column(name = "taxonomy", nullable = false, columnDefinition = "jsonb")
    private String taxonomy;

    @Column(name = "triage_weights", nullable = false, columnDefinition = "jsonb")
    private String triageWeights;

    @Column(name = "changed_by")
    private UUID changedBy;

    @Column(name = "change_note", length = 1000)
    private String changeNote;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected PolicyEntity() {
        // JPA
    }

    public Integer getVersion() {
        return version;
    }

    public Instant getEffectiveFrom() {
        return effectiveFrom;
    }

    public Instant getEffectiveTo() {
        return effectiveTo;
    }

    public String getTaxonomy() {
        return taxonomy;
    }

    public String getTriageWeights() {
        return triageWeights;
    }

    public String getChangeNote() {
        return changeNote;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public boolean isInForceAt(Instant when) {
        return !effectiveFrom.isAfter(when) && (effectiveTo == null || effectiveTo.isAfter(when));
    }

    @Override
    public String toString() {
        return "PolicyEntity[version=%d, from=%s, to=%s]"
                .formatted(version, effectiveFrom, effectiveTo);
    }
}
