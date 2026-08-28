package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.EnforcementEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.UUID;

@Repository
public interface EnforcementRepository extends JpaRepository<EnforcementEntity, UUID> {

    @Query("SELECT e FROM EnforcementEntity e WHERE e.userId = :userId ORDER BY e.createdAt DESC")
    List<EnforcementEntity> findForUser(@Param("userId") UUID userId, Limit limit);

    @Query("SELECT e FROM EnforcementEntity e WHERE e.decisionId = :decisionId")
    List<EnforcementEntity> findByDecision(@Param("decisionId") UUID decisionId);

    /**
     * Enforcements nobody has been told about.
     *
     * <p>A queryable defect rather than an invisible one. Enforcing without notifying is what people
     * experience as "my account stopped working for no reason", and it is the most avoidable cause of a
     * grievance somebody cannot even appeal — because they do not know what to appeal against.
     */
    @Query("""
            SELECT e FROM EnforcementEntity e
            WHERE e.noticeSentAt IS NULL AND e.reversedAt IS NULL
            ORDER BY e.createdAt
            """)
    List<EnforcementEntity> findUnnotified(Limit limit);
}
