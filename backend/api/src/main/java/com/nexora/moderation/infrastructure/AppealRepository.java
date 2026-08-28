package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.AppealEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface AppealRepository extends JpaRepository<AppealEntity, UUID> {

    /** Backs the one-appeal-per-decision rule with a clear error rather than a constraint violation. */
    @Query("SELECT a FROM AppealEntity a WHERE a.decisionId = :decisionId")
    Optional<AppealEntity> findByDecision(@Param("decisionId") UUID decisionId);

    @Query("SELECT a FROM AppealEntity a WHERE a.appellantId = :userId ORDER BY a.createdAt DESC")
    List<AppealEntity> findByAppellant(@Param("userId") UUID userId, Limit limit);

    /**
     * The appeals queue, earliest deadline first.
     *
     * <p>Ordered by deadline rather than by the severity of the original decision, unlike every case queue.
     * An appeal is somebody living with a penalty they say is wrong, and the cost of the wait is the same
     * whether the original case was about spam or about harassment — so the fair order is who has waited
     * longest.
     */
    @Query("""
            SELECT a FROM AppealEntity a
            WHERE a.status IN ('RECEIVED', 'IN_REVIEW')
            ORDER BY a.slaDeadline ASC, a.createdAt ASC
            """)
    List<AppealEntity> findQueue(Limit limit);

    @Query("SELECT COUNT(a) FROM AppealEntity a WHERE a.status IN ('RECEIVED', 'IN_REVIEW')")
    long countOpen();
}
