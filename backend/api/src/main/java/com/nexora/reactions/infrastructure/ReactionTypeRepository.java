package com.nexora.reactions.infrastructure;

import com.nexora.reactions.domain.ReactionTypeEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.stereotype.Repository;

import java.util.List;

@Repository
public interface ReactionTypeRepository extends JpaRepository<ReactionTypeEntity, String> {

    /**
     * The reaction types currently on offer.
     *
     * <p>Only active ones. A retired type must stop being offered while existing reactions of that type keep
     * resolving, so retirement is a flag rather than a delete.
     */
    @Query("SELECT t FROM ReactionTypeEntity t WHERE t.active = true ORDER BY t.sortOrder")
    List<ReactionTypeEntity> findActiveOrdered();

    @Query("SELECT COUNT(t) > 0 FROM ReactionTypeEntity t WHERE t.key = :key AND t.active = true")
    boolean isActive(String key);
}
