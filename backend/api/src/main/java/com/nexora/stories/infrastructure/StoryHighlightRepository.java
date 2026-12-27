package com.nexora.stories.infrastructure;

import com.nexora.stories.domain.StoryHighlightEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.UUID;

/** Highlights, by owner in profile order. */
@Repository
public interface StoryHighlightRepository extends JpaRepository<StoryHighlightEntity, UUID> {

    /** One owner's highlights, in the order the profile row shows them. Bounded by the per-owner ceiling. */
    @Query("""
            SELECT h FROM StoryHighlightEntity h
             WHERE h.ownerId = :ownerId
             ORDER BY h.position ASC, h.id ASC
            """)
    List<StoryHighlightEntity> findByOwner(@Param("ownerId") UUID ownerId, Limit limit);

    /** One owner-scoped mutation lock for the bounded profile order and all its highlight items. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(
                hashtextextended(concat('nexora:stories:highlight-owner:v1:', CAST(:ownerId AS text)), 0))
            """, nativeQuery = true)
    Integer lockMutationOwner(@Param("ownerId") UUID ownerId);

    @Query("SELECT COUNT(h) FROM StoryHighlightEntity h WHERE h.ownerId = :ownerId")
    long countByOwner(@Param("ownerId") UUID ownerId);
}
