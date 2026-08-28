package com.nexora.media.infrastructure;

import com.nexora.media.domain.MediaVariantEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface MediaVariantRepository extends JpaRepository<MediaVariantEntity, UUID> {

    List<MediaVariantEntity> findByAssetId(UUID assetId);

    /**
     * Every variant for a page of assets, in one query.
     *
     * <p>Ordered by {@code assetId} then {@code variant} so the grouping the caller does is stable, which
     * matters because clients pick a rendition by position when they do not recognise a variant name.
     */
    @Query("""
            SELECT v FROM MediaVariantEntity v
            WHERE v.assetId IN :assetIds
            ORDER BY v.assetId, v.variant
            """)
    List<MediaVariantEntity> findByAssetIdIn(@Param("assetIds") Collection<UUID> assetIds);

    /**
     * Removes an asset's variants so processing can be retried cleanly.
     *
     * <p>A retry that appended instead of replacing would violate the
     * {@code (asset_id, variant, content_type)} unique constraint and turn a recoverable processing failure
     * into a permanent one.
     */
    @Modifying
    @Query("DELETE FROM MediaVariantEntity v WHERE v.assetId = :assetId")
    int deleteByAssetId(@Param("assetId") UUID assetId);
}
