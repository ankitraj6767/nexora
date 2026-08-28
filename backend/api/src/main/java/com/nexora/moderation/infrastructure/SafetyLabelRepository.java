package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.SafetyLabelEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface SafetyLabelRepository extends JpaRepository<SafetyLabelEntity, UUID> {

    @Query("""
            SELECT l FROM SafetyLabelEntity l
            WHERE l.contentType = :contentType AND l.contentId = :contentId AND l.removedAt IS NULL
            """)
    Optional<SafetyLabelEntity> findActive(@Param("contentType") String contentType,
                                           @Param("contentId") UUID contentId);

    /**
     * Active labels for a page of content, in one query.
     *
     * <p>Required by the visibility evaluator's batch path, and the reason the label stage can run on list
     * surfaces at all. Without it, applying labels to a twenty-post feed page costs twenty extra queries — so
     * the stage would end up skipped on lists, and a safety label that only applies on the detail page is not
     * a safety label.
     */
    @Query("""
            SELECT l FROM SafetyLabelEntity l
            WHERE l.contentType = :contentType AND l.contentId IN :contentIds AND l.removedAt IS NULL
            """)
    List<SafetyLabelEntity> findActiveAmong(@Param("contentType") String contentType,
                                            @Param("contentIds") Collection<UUID> contentIds);

    @Query("SELECT l FROM SafetyLabelEntity l WHERE l.caseId = :caseId")
    List<SafetyLabelEntity> findByCase(@Param("caseId") UUID caseId);

    /**
     * Containment that has been sitting unreviewed.
     *
     * <p>{@code PENDING_REVIEW} hides content before any human has looked, which is right for a severity-5
     * report and indefensible if it lasts. This makes the duration measurable: content contained for longer
     * than its SLA is an author who has been silently taken down by an unreviewed report, and nobody would
     * otherwise know.
     */
    @Query("""
            SELECT l FROM SafetyLabelEntity l
            WHERE l.labelType = 'PENDING_REVIEW' AND l.removedAt IS NULL AND l.appliedAt < :before
            ORDER BY l.appliedAt
            """)
    List<SafetyLabelEntity> findStaleContainment(@Param("before") Instant before, Limit limit);

    @Query("""
            SELECT COUNT(l) FROM SafetyLabelEntity l
            WHERE l.labelType = 'PENDING_REVIEW' AND l.removedAt IS NULL
            """)
    long countActiveContainment();
}
