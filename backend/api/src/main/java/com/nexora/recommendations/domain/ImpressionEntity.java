package com.nexora.recommendations.domain;

import com.nexora.recommendations.api.RecommendationDomain;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * That a recommendation was shown, and what happened to it.
 *
 * <h2>The only reason recommendations can be evaluated at all</h2>
 * Without this table there is no way to say whether a suggestion list is any good: a rising follow count could be
 * the recommender working or could be the product growing. With it, accept rate per domain and per reason code is
 * measurable, and — more importantly — brief §47's counter-metric is measurable too. A recommender whose accept
 * rate rises while its dismiss rate rises faster is getting worse, and that is invisible without recording both.
 *
 * <h2>A dismissal is also a suppression</h2>
 * {@code DISMISSED} is read back by the generator, which excludes anything the viewer has dismissed. That is the
 * difference between "not interested" being a real control and being a button that hides one card: without the
 * read-back, the same suggestion returns on the next cache refresh, which is the single most common complaint about
 * recommendation surfaces.
 */
@Entity
@Table(name = "recommendations_impression")
public class ImpressionEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "domain", nullable = false, length = 24, updatable = false)
    private String domain;

    /**
     * The recommended thing, not the {@code recommendations_candidate} row.
     *
     * <p>The column name says {@code candidate_id} and it holds the <b>candidate's</b> id — the user, community or
     * post being suggested — rather than the cache row's primary key. That is deliberate: the cache row expires and
     * is regenerated with a new id, so keying suppression on it would mean a dismissal stopped applying at the next
     * refresh, which is exactly the bug the class comment describes.
     */
    @Column(name = "candidate_id", nullable = false, updatable = false)
    private UUID candidateId;

    @Column(name = "position", nullable = false, updatable = false)
    private short position;

    @Column(name = "outcome", nullable = false, length = 24)
    private String outcome = Outcome.SHOWN.name();

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected ImpressionEntity() {
        // JPA
    }

    public static ImpressionEntity of(UUID id, UUID userId, RecommendationDomain domain,
                                      UUID candidateId, int position, Outcome outcome, Instant now) {
        ImpressionEntity impression = new ImpressionEntity();
        impression.id = id;
        impression.userId = userId;
        impression.domain = domain.name();
        impression.candidateId = candidateId;
        impression.position = (short) Math.max(0, Math.min(position, Short.MAX_VALUE));
        impression.outcome = outcome.name();
        impression.createdAt = now;
        return impression;
    }

    /** Mirrors {@code recommendations_impression_outcome_valid}. */
    public enum Outcome {
        /** Rendered to the viewer. */
        SHOWN,
        /** Acted on — followed, joined, opened. */
        ACCEPTED,
        /** Explicitly rejected. Suppresses the candidate from future sets. */
        DISMISSED
    }

    /**
     * Records what happened.
     *
     * <p>Only ever moves away from {@code SHOWN}. An accept must not be overwritten by a later impression of the
     * same thing, because the row is the record that it worked — and a dismissal must not be overwritten either,
     * since that is the suppression.
     */
    public void resolve(Outcome outcome) {
        if (Outcome.SHOWN.name().equals(this.outcome)) {
            this.outcome = outcome.name();
        }
    }

    public UUID getId() {
        return id;
    }

    public UUID getUserId() {
        return userId;
    }

    public RecommendationDomain getDomain() {
        return RecommendationDomain.valueOf(domain);
    }

    public UUID getCandidateId() {
        return candidateId;
    }

    public int getPosition() {
        return position;
    }

    public Outcome getOutcome() {
        return Outcome.valueOf(outcome);
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    @Override
    public String toString() {
        return "ImpressionEntity[id=%s, user=%s, domain=%s, candidate=%s, outcome=%s]"
                .formatted(id, userId, domain, candidateId, outcome);
    }
}
