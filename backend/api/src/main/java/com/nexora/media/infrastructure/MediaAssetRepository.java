package com.nexora.media.infrastructure;

import com.nexora.media.domain.MediaAssetEntity;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.jpa.repository.QueryHints;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface MediaAssetRepository extends JpaRepository<MediaAssetEntity, UUID> {

    @Query("SELECT a FROM MediaAssetEntity a WHERE a.id = :id AND a.deletedAt IS NULL")
    Optional<MediaAssetEntity> findLive(@Param("id") UUID id);

    /**
     * Batch hydration for a post's gallery.
     *
     * <p>The single most important query in this repository: without it, rendering a 20-post feed where each
     * post carries four images is 80 queries. Deleted assets are excluded here rather than filtered by the
     * caller, so a caller cannot forget.
     */
    @Query("SELECT a FROM MediaAssetEntity a WHERE a.id IN :ids AND a.deletedAt IS NULL")
    List<MediaAssetEntity> findAllLiveByIdIn(@Param("ids") Collection<UUID> ids);

    /** Claim a confirmed own asset once; an exact target retry is allowed. */
    @Modifying(flushAutomatically = true)
    @Query("""
            UPDATE MediaAssetEntity a
               SET a.attachedToType = :targetType, a.attachedToId = :targetId
             WHERE a.id = :id AND a.ownerId = :ownerId AND a.deletedAt IS NULL
               AND a.status IN ('UPLOADED', 'PROCESSING', 'READY', 'FAILED')
               AND (a.attachedToId IS NULL
                    OR (a.attachedToId = :targetId AND a.attachedToType = :targetType))
            """)
    int claimAttachment(@Param("id") UUID id, @Param("ownerId") UUID ownerId,
                        @Param("targetType") String targetType, @Param("targetId") UUID targetId);

    /** Single successful own READY GIF claim; no retry/target reuse or generic asset kind. */
    @Modifying(flushAutomatically = true)
    @Query("""
            UPDATE MediaAssetEntity a
               SET a.attachedToType = 'COMMENT', a.attachedToId = :commentId
             WHERE a.id = :assetId AND a.ownerId = :ownerId AND a.deletedAt IS NULL
               AND a.kind = 'GIF' AND a.status = 'READY'
               AND a.attachedToType IS NULL AND a.attachedToId IS NULL
               AND EXISTS (SELECT 1 FROM MediaVariantEntity v WHERE v.assetId = a.id
                           AND v.variant = 'ORIGINAL' AND v.contentType = 'image/gif')
            """)
    int claimReadyCommentGif(@Param("ownerId") UUID ownerId, @Param("commentId") UUID commentId,
                             @Param("assetId") UUID assetId);

    /**
     * Current authoritative scalar references and asset row in the same query.
     * Attachment owner/target must be checked against the caller's authorized comment before rendering;
     * scalar values are not substituted by a possibly already managed entity's previous attachment.
     */
    @Query("""
            SELECT a, a.ownerId, a.attachedToId
              FROM MediaAssetEntity a
             WHERE a.id IN :ids AND a.deletedAt IS NULL
               AND a.kind = 'GIF' AND a.status = 'READY'
               AND a.attachedToType = 'COMMENT' AND a.attachedToId IS NOT NULL
               AND EXISTS (SELECT 1 FROM MediaVariantEntity v WHERE v.assetId = a.id
                           AND v.variant = 'ORIGINAL' AND v.contentType = 'image/gif')
            """)
    List<Object[]> readyCommentGifClaims(@Param("ids") Collection<UUID> assetIds);

    /** Release only the exact owner/target GIF; the comment's immutable reference remains in its archive. */
    @Modifying(flushAutomatically = true)
    @Query("""
            UPDATE MediaAssetEntity a SET a.attachedToType = NULL, a.attachedToId = NULL
             WHERE a.id = :assetId AND a.ownerId = :ownerId AND a.kind = 'GIF'
               AND a.attachedToType = 'COMMENT' AND a.attachedToId = :commentId
            """)
    int releaseCommentGif(@Param("ownerId") UUID ownerId, @Param("commentId") UUID commentId,
                          @Param("assetId") UUID assetId);

    /**
     * The processing queue.
     *
     * <p>{@code PESSIMISTIC_WRITE} with {@code SKIP_LOCKED} so several worker instances take disjoint
     * batches. Without the skip, a second instance blocks on the first's rows and adds no throughput while
     * looking busy — the same reasoning as {@code OutboxDrainWorker}.
     *
     * <p>{@code FAILED} is included because a processing failure is retryable: the object is still in the
     * uploads bucket, and the usual cause is a transient scanner or storage error. {@code REJECTED} is not
     * included, because that is a decision and re-deciding it on a timer would make policy non-deterministic.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@jakarta.persistence.QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("""
            SELECT a FROM MediaAssetEntity a
            WHERE a.status IN ('UPLOADED', 'PROCESSING', 'FAILED')
              AND a.kind <> 'VIDEO'
              AND a.deletedAt IS NULL
              AND a.processingAttempts < :maxAttempts
            ORDER BY a.createdAt
            """)
    List<MediaAssetEntity> claimForProcessing(@Param("maxAttempts") int maxAttempts, Limit limit);

    /**
     * The video queue: uploaded or failed videos, plus any whose attempt started before {@code staleBefore}
     * (its worker died). An attempt still inside its lease is left alone, because it is running.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @QueryHints(@jakarta.persistence.QueryHint(name = "jakarta.persistence.lock.timeout", value = "-2"))
    @Query("""
            SELECT a FROM MediaAssetEntity a
            WHERE a.kind = 'VIDEO'
              AND a.deletedAt IS NULL
              AND a.processingAttempts < :maxAttempts
              AND (a.status IN ('UPLOADED', 'FAILED')
                   OR (a.status = 'PROCESSING'
                       AND (a.processingStartedAt IS NULL OR a.processingStartedAt < :staleBefore)))
            ORDER BY a.createdAt
            """)
    List<MediaAssetEntity> claimVideosForProcessing(@Param("maxAttempts") int maxAttempts,
                                                    @Param("staleBefore") java.time.Instant staleBefore,
                                                    Limit limit);

    /**
     * Assets that exhausted their attempts and are waiting for a person.
     *
     * <p>Surfaced through the admin operations view rather than only logged, because "some uploads never
     * finish" is a report we would otherwise receive from users.
     */
    @Query("""
            SELECT a FROM MediaAssetEntity a
            WHERE a.status = 'FAILED' AND a.deletedAt IS NULL AND a.processingAttempts >= :maxAttempts
            ORDER BY a.createdAt DESC
            """)
    List<MediaAssetEntity> findExhausted(@Param("maxAttempts") int maxAttempts, Limit limit);

    /**
     * Assets whose bytes never arrived, or arrived and were never attached to anything.
     *
     * <p>Both are the same problem from storage's point of view: an object nothing will ever reference. A
     * composer that was abandoned halfway is the overwhelmingly common cause, so this is a routine cleanup
     * rather than an anomaly, and it must not touch anything attached.
     */
    @Query("""
            SELECT a FROM MediaAssetEntity a
            WHERE a.attachedToId IS NULL
              AND a.deletedAt IS NULL
              AND a.createdAt < :before
            ORDER BY a.createdAt
            """)
    List<MediaAssetEntity> findOrphans(@Param("before") Instant before, Limit limit);

    /**
     * An owner's assets, first page.
     *
     * <p>Split from the cursor form because {@code (:before IS NULL OR ...)} sends an untyped null that
     * PostgreSQL refuses — a 500 on the first page only. {@code PostRepository} carries the same split and
     * explains it at length; the mistake is easy enough to repeat that it is worth noting at each site.
     */
    @Query("""
            SELECT a FROM MediaAssetEntity a
            WHERE a.ownerId = :ownerId AND a.deletedAt IS NULL
            ORDER BY a.createdAt DESC
            """)
    List<MediaAssetEntity> findOwnedByFirstPage(@Param("ownerId") UUID ownerId, Limit limit);

    @Query("""
            SELECT a FROM MediaAssetEntity a
            WHERE a.ownerId = :ownerId AND a.deletedAt IS NULL AND a.createdAt < :before
            ORDER BY a.createdAt DESC
            """)
    List<MediaAssetEntity> findOwnedByAfter(@Param("ownerId") UUID ownerId,
                                            @Param("before") Instant before,
                                            Limit limit);

    /**
     * The owner's media library ({@code GET /media/mine}), newest first, first page. Keyset on
     * {@code (createdAt, id)} so two uploads in one instant cannot repeat or vanish across a page boundary; served by
     * {@code media_asset_owner_keyset_idx} (V1071). Caption tracks are excluded: they are managed through their
     * video, never on their own.
     */
    @Query("""
            SELECT a FROM MediaAssetEntity a
            WHERE a.ownerId = :ownerId AND a.deletedAt IS NULL AND a.kind <> 'CAPTION'
            ORDER BY a.createdAt DESC, a.id DESC
            """)
    List<MediaAssetEntity> findLibraryFirstPage(@Param("ownerId") UUID ownerId, Limit limit);

    @Query("""
            SELECT a FROM MediaAssetEntity a
            WHERE a.ownerId = :ownerId AND a.deletedAt IS NULL AND a.kind <> 'CAPTION'
              AND (a.createdAt < :createdAt OR (a.createdAt = :createdAt AND a.id < :id))
            ORDER BY a.createdAt DESC, a.id DESC
            """)
    List<MediaAssetEntity> findLibraryAfter(@Param("ownerId") UUID ownerId,
                                            @Param("createdAt") Instant createdAt,
                                            @Param("id") UUID id,
                                            Limit limit);

    /** Dispatches on the cursor so callers do not repeat the branch. */
    default List<MediaAssetEntity> findOwnedBy(UUID ownerId, Instant before, Limit limit) {
        return before == null
                ? findOwnedByFirstPage(ownerId, limit)
                : findOwnedByAfter(ownerId, before, limit);
    }

    /**
     * Assets currently claimed by one piece of content.
     *
     * <p>Indexed by {@code media_asset_attachment_idx}. Exists so detaching on delete is a targeted query:
     * the obvious alternative — scanning every asset and comparing in Java — is correct at ten rows and an
     * outage at ten million.
     */
    @Query("""
            SELECT a FROM MediaAssetEntity a
            WHERE a.attachedToType = :type AND a.attachedToId = :targetId AND a.deletedAt IS NULL
            """)
    List<MediaAssetEntity> findByAttachment(@Param("type") String attachmentType,
                                            @Param("targetId") UUID targetId);

    /**
     * Counts an owner's ready image assets. Backs the profile "Media" tab's count without loading rows.
     */
    @Query("""
            SELECT COUNT(a) FROM MediaAssetEntity a
            WHERE a.ownerId = :ownerId AND a.deletedAt IS NULL AND a.status = 'READY'
            """)
    long countReadyOwnedBy(@Param("ownerId") UUID ownerId);

    /**
     * Soft-deletes every asset belonging to an owner, for the account-deletion saga.
     *
     * <p>A bulk update rather than a load-and-save loop: an account with ten thousand photos would otherwise
     * be ten thousand entities in the persistence context. The storage objects are removed separately by
     * prefix, and the saga verifies the prefix is empty afterwards.
     */
    @Modifying
    @Query("UPDATE MediaAssetEntity a SET a.deletedAt = :now WHERE a.ownerId = :ownerId "
            + "AND a.deletedAt IS NULL")
    int softDeleteAllOwnedBy(@Param("ownerId") UUID ownerId, @Param("now") Instant now);
}
