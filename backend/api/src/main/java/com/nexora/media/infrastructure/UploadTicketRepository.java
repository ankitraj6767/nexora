package com.nexora.media.infrastructure;

import com.nexora.media.domain.UploadTicketEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface UploadTicketRepository extends JpaRepository<UploadTicketEntity, UUID> {

    /**
     * The most recent ticket for an asset.
     *
     * <p>Plural in the schema, singular in practice: a re-issued ticket for the same asset would be a second
     * row, and completion must compare against the one that was actually signed last. Ordering by
     * {@code createdAt DESC} rather than assuming uniqueness keeps that correct if re-issue is ever added.
     */
    @Query("SELECT t FROM UploadTicketEntity t WHERE t.assetId = :assetId ORDER BY t.createdAt DESC")
    List<UploadTicketEntity> findByAssetIdNewestFirst(@Param("assetId") UUID assetId, Limit limit);

    default Optional<UploadTicketEntity> findNewestForAsset(UUID assetId) {
        return findByAssetIdNewestFirst(assetId, Limit.of(1)).stream().findFirst();
    }

    /**
     * Expired, unconsumed tickets — the assets that will never arrive.
     *
     * <p>Bounded and ordered so the sweep is a predictable amount of work per pass rather than one enormous
     * transaction the first time it runs against a backlog.
     */
    @Query("""
            SELECT t FROM UploadTicketEntity t
            WHERE t.consumedAt IS NULL AND t.expiresAt < :now
            ORDER BY t.expiresAt
            """)
    List<UploadTicketEntity> findExpiredUnconsumed(@Param("now") Instant now, Limit limit);

    /** How many tickets this owner has open. A cheap brake on ticket farming beyond the rate limiter. */
    @Query("""
            SELECT COUNT(t) FROM UploadTicketEntity t
            WHERE t.ownerId = :ownerId AND t.consumedAt IS NULL AND t.expiresAt > :now
            """)
    long countOpenForOwner(@Param("ownerId") UUID ownerId, @Param("now") Instant now);

    /**
     * Whether this owner holds an unexpired ticket for exactly this key.
     *
     * <p>Used only by the local-filesystem upload endpoint, which has no presigned signature to rely on and
     * must therefore re-derive the authorization itself. Matching on {@code (key, owner)} rather than key alone
     * is what stops one account writing to a key another account was issued.
     */
    @Query("""
            SELECT COUNT(t) > 0 FROM UploadTicketEntity t
            WHERE t.storageKey = :storageKey AND t.ownerId = :ownerId AND t.expiresAt > :now
            """)
    boolean existsUnexpiredForKeyAndOwner(@Param("storageKey") String storageKey,
                                          @Param("ownerId") UUID ownerId,
                                          @Param("now") Instant now);
}
