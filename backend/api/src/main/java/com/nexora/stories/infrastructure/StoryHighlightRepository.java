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

    @Query("SELECT COUNT(h) FROM StoryHighlightEntity h WHERE h.ownerId = :ownerId")
    long countByOwner(@Param("ownerId") UUID ownerId);
}
