package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.PolicyEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.stereotype.Repository;

import java.util.Optional;

@Repository
public interface PolicyRepository extends JpaRepository<PolicyEntity, Integer> {

    /**
     * The policy currently in force.
     *
     * <p>Ordered by version rather than by {@code effective_from}, and takes the highest. Two rows could
     * legitimately have the same effective date during a same-day correction, and version is the tiebreaker
     * that is guaranteed unique — ordering by date alone would make "which policy is in force" depend on row
     * order, which is to say undefined.
     */
    @Query("""
            SELECT p FROM PolicyEntity p
            WHERE p.effectiveFrom <= CURRENT_TIMESTAMP
              AND (p.effectiveTo IS NULL OR p.effectiveTo > CURRENT_TIMESTAMP)
            ORDER BY p.version DESC
            LIMIT 1
            """)
    Optional<PolicyEntity> findInForce();
}
