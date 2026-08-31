package com.nexora.shortvideo.infrastructure;

import com.nexora.shortvideo.domain.WatchProgressEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface WatchProgressRepository
        extends JpaRepository<WatchProgressEntity, WatchProgressEntity.Key> {

    @Query("SELECT p FROM WatchProgressEntity p WHERE p.itemId = :itemId AND p.viewerId = :viewerId")
    Optional<WatchProgressEntity> find(@Param("itemId") UUID itemId, @Param("viewerId") UUID viewerId);

    /**
     * Resume points for a whole page, in one query.
     *
     * <p>The immersive feed hands the client ten videos at a time and each carries a resume position. Asked per
     * video that is ten round trips on the surface with the tightest latency budget in the product.
     */
    @Query("""
            SELECT p FROM WatchProgressEntity p
             WHERE p.viewerId = :viewerId AND p.itemId IN :itemIds
            """)
    List<WatchProgressEntity> findForViewer(@Param("viewerId") UUID viewerId,
                                            @Param("itemIds") Collection<UUID> itemIds);

    @Modifying
    @Query(value = "DELETE FROM shortvideo_progress WHERE updated_at < :before", nativeQuery = true)
    int deleteOlderThan(@Param("before") Instant before);

    @Modifying
    @Query(value = "DELETE FROM shortvideo_progress WHERE viewer_id = :viewerId", nativeQuery = true)
    int deleteByViewer(@Param("viewerId") UUID viewerId);
}
