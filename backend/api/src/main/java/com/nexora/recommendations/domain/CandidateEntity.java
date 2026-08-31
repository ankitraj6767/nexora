package com.nexora.recommendations.domain;

import com.nexora.recommendations.api.RecommendationDomain;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

/**
 * One generated, scored candidate.
 *
 * <h2>Candidates are cached, not computed per request</h2>
 * Generation reads the social graph, the community roster, the interest topics and the video catalogue. Doing that
 * on every request to a Discover surface would make the cheapest-looking screen in the product the most expensive
 * one. So a set is generated once per {@link RecommendationDomain#cacheTtl()} and served from here.
 *
 * <p>The consequence, stated because it is the thing a reader will wonder about: a person the viewer followed two
 * minutes ago can still be in the cached set. That is handled at <b>read</b> time by re-filtering against the live
 * graph — the cache decides what is worth considering and the read decides what is shown, which is the same
 * "index is a candidate set" split the search module uses.
 *
 * <h2>{@code expires_at} rather than a TTL on the query</h2>
 * Stored absolute, so a change to the configured TTL does not retroactively expire or resurrect a set. Same
 * reasoning as a story's expiry, and the same failure it avoids: a shortened TTL that made every cached
 * recommendation vanish at once would empty every Discover surface simultaneously.
 */
@Entity
@Table(name = "recommendations_candidate")
public class CandidateEntity {

    /** Matches {@code recommendations_candidate.reason_code}. */
    public static final int REASON_MAX = 48;

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "user_id", nullable = false, updatable = false)
    private UUID userId;

    @Column(name = "domain", nullable = false, length = 24, updatable = false)
    private String domain;

    /**
     * What kind of thing {@code candidate_id} names.
     *
     * <p>Redundant with {@code domain} today — {@code PEOPLE} always names a user, {@code POSTS} always a post —
     * and kept because the redundancy is load-bearing for one case: {@code CREATORS} also names a user, so a
     * consumer that keyed only on the domain would need a mapping table in code. The column makes the id's type
     * readable from the row.
     */
    @Column(name = "candidate_type", nullable = false, length = 24, updatable = false)
    private String candidateType;

    @Column(name = "candidate_id", nullable = false, updatable = false)
    private UUID candidateId;

    @Column(name = "score", nullable = false)
    private float score;

    @Column(name = "reason_code", length = REASON_MAX)
    private String reasonCode;

    @Column(name = "generated_at", nullable = false, updatable = false)
    private Instant generatedAt;

    @Column(name = "expires_at", nullable = false)
    private Instant expiresAt;

    protected CandidateEntity() {
        // JPA
    }

    public static CandidateEntity of(UUID id, UUID userId, RecommendationDomain domain,
                                     CandidateType candidateType, UUID candidateId, double score,
                                     String reasonCode, Instant now) {
        CandidateEntity candidate = new CandidateEntity();
        candidate.id = id;
        candidate.userId = userId;
        candidate.domain = domain.name();
        candidate.candidateType = candidateType.name();
        candidate.candidateId = candidateId;
        candidate.score = (float) score;
        candidate.reasonCode = reasonCode;
        candidate.generatedAt = now;
        candidate.expiresAt = now.plus(domain.cacheTtl());
        return candidate;
    }

    /** What a {@code candidate_id} names. */
    public enum CandidateType {
        USER, COMMUNITY, PAGE, POST, SHORT_VIDEO, EVENT, TOPIC
    }

    public boolean isExpired(Instant now) {
        return expiresAt.isBefore(now);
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

    public CandidateType getCandidateType() {
        return CandidateType.valueOf(candidateType);
    }

    public UUID getCandidateId() {
        return candidateId;
    }

    public double getScore() {
        return score;
    }

    public String getReasonCode() {
        return reasonCode;
    }

    public Instant getGeneratedAt() {
        return generatedAt;
    }

    public Instant getExpiresAt() {
        return expiresAt;
    }

    @Override
    public String toString() {
        return "CandidateEntity[id=%s, user=%s, domain=%s, candidate=%s, score=%.4f, reason=%s]"
                .formatted(id, userId, domain, candidateId, score, reasonCode);
    }
}
