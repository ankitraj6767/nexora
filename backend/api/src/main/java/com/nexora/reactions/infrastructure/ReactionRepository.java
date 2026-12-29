package com.nexora.reactions.infrastructure;

import com.nexora.reactions.domain.ReactionEntity;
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
public interface ReactionRepository extends JpaRepository<ReactionEntity, UUID> {

    /** Serializes desired-state reaction PUTs for a single actor and target. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(
                concat('nexora:reactions:put:v1:', :targetType, ':', CAST(:targetId AS text), ':', CAST(:actorId AS text)), 0))
            """, nativeQuery = true)
    Integer lockPut(@Param("targetType") String targetType, @Param("targetId") UUID targetId,
                    @Param("actorId") UUID actorId);

    @Query("""
            SELECT r FROM ReactionEntity r
             WHERE r.targetType = :targetType
               AND r.targetId = :targetId
               AND r.actorId = :actorId
            """)
    Optional<ReactionEntity> findOwn(@Param("targetType") String targetType,
                                    @Param("targetId") UUID targetId,
                                    @Param("actorId") UUID actorId);

    /**
     * The viewer's own reaction across a page of targets.
     *
     * <p>Returns {@code [targetId, reactionType]} pairs so a feed page can render "you reacted" without a
     * query per post. Without this, showing the viewer's own reaction state — which every post needs —
     * would be the N+1 that makes a feed page unaffordable.
     */
    @Query("""
            SELECT r.targetId, r.reactionType FROM ReactionEntity r
             WHERE r.targetType = :targetType
               AND r.targetId IN :targetIds
               AND r.actorId = :actorId
            """)
    List<Object[]> findOwnAmong(@Param("targetType") String targetType,
                                @Param("targetIds") Collection<UUID> targetIds,
                                @Param("actorId") UUID actorId);

    @Modifying
    @Query("""
            DELETE FROM ReactionEntity r
             WHERE r.targetType = :targetType
               AND r.targetId = :targetId
               AND r.actorId = :actorId
            """)
    int deleteOwn(@Param("targetType") String targetType,
                  @Param("targetId") UUID targetId,
                  @Param("actorId") UUID actorId);

    /**
     * Who reacted, newest first. The "reactions" sheet on a post.
     *
     * <p>Deliberately returns actor ids only. The caller hydrates profiles through the privacy gate, so a
     * reaction list cannot become a way to enumerate accounts that would otherwise be invisible to this
     * viewer.
     *
     * <p>Split into filtered and unfiltered forms rather than using {@code (:type IS NULL OR ...)}: on
     * PostgreSQL that pattern sends an untyped null and the server answers "could not determine data type
     * of parameter", so the unfiltered call — the common one — would be a 500. The same mistake cost a 500
     * on every timeline first page before it was found.
     */
    @Query("""
            SELECT r.actorId FROM ReactionEntity r
             WHERE r.targetType = :targetType
               AND r.targetId = :targetId
             ORDER BY r.createdAt DESC
            """)
    List<UUID> findActorIds(@Param("targetType") String targetType,
                            @Param("targetId") UUID targetId,
                            org.springframework.data.domain.Limit limit);

    @Query("""
            SELECT r.actorId FROM ReactionEntity r
             WHERE r.targetType = :targetType
               AND r.targetId = :targetId
               AND r.reactionType = :reactionType
             ORDER BY r.createdAt DESC
            """)
    List<UUID> findActorIdsByType(@Param("targetType") String targetType,
                                  @Param("targetId") UUID targetId,
                                  @Param("reactionType") String reactionType,
                                  org.springframework.data.domain.Limit limit);

    @Query("""
            SELECT COUNT(r) FROM ReactionEntity r
             WHERE r.targetType = :targetType AND r.targetId = :targetId
            """)
    long countForTarget(@Param("targetType") String targetType, @Param("targetId") UUID targetId);

    @Query("""
            SELECT COUNT(r) FROM ReactionEntity r
             WHERE r.targetType = :targetType AND r.targetId = :targetId AND r.reactionType = :reactionType
            """)
    long countForTargetAndType(@Param("targetType") String targetType, @Param("targetId") UUID targetId,
                               @Param("reactionType") String reactionType);

    // ------------------------------------------------------------------ paged actors
    //
    // Keyset on (created_at DESC, actor_id DESC), served by reactions_reaction_target_recent_idx (V1049). Native for
    // the row-value comparison, which is what lets the page boundary be a single index condition. Four statements
    // rather than `(:type IS NULL OR ...)` for the untyped-null reason on findActorIds; the defaults dispatch.

    @Query(value = """
            SELECT * FROM reactions_reaction r
             WHERE r.target_type = :targetType AND r.target_id = :targetId
             ORDER BY r.created_at DESC, r.actor_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<ReactionEntity> findActorsFirstPage(@Param("targetType") String targetType,
                                             @Param("targetId") UUID targetId,
                                             @Param("max") int max);

    @Query(value = """
            SELECT * FROM reactions_reaction r
             WHERE r.target_type = :targetType AND r.target_id = :targetId AND r.reaction_type = :reactionType
             ORDER BY r.created_at DESC, r.actor_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<ReactionEntity> findActorsFirstPageOfType(@Param("targetType") String targetType,
                                                   @Param("targetId") UUID targetId,
                                                   @Param("reactionType") String reactionType,
                                                   @Param("max") int max);

    @Query(value = """
            SELECT * FROM reactions_reaction r
             WHERE r.target_type = :targetType AND r.target_id = :targetId
               AND (r.created_at, r.actor_id) < (:before, :beforeId)
             ORDER BY r.created_at DESC, r.actor_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<ReactionEntity> findActorsPageBefore(@Param("targetType") String targetType,
                                              @Param("targetId") UUID targetId,
                                              @Param("before") Instant before,
                                              @Param("beforeId") UUID beforeId,
                                              @Param("max") int max);

    @Query(value = """
            SELECT * FROM reactions_reaction r
             WHERE r.target_type = :targetType AND r.target_id = :targetId AND r.reaction_type = :reactionType
               AND (r.created_at, r.actor_id) < (:before, :beforeId)
             ORDER BY r.created_at DESC, r.actor_id DESC
             LIMIT :max
            """, nativeQuery = true)
    List<ReactionEntity> findActorsPageOfTypeBefore(@Param("targetType") String targetType,
                                                    @Param("targetId") UUID targetId,
                                                    @Param("reactionType") String reactionType,
                                                    @Param("before") Instant before,
                                                    @Param("beforeId") UUID beforeId,
                                                    @Param("max") int max);

    default List<ReactionEntity> findActorsFirst(String targetType, UUID targetId, String reactionType, int max) {
        return reactionType == null
                ? findActorsFirstPage(targetType, targetId, max)
                : findActorsFirstPageOfType(targetType, targetId, reactionType, max);
    }

    default List<ReactionEntity> findActorsBefore(String targetType, UUID targetId, String reactionType,
                                                  Instant before, UUID beforeId, int max) {
        return reactionType == null
                ? findActorsPageBefore(targetType, targetId, before, beforeId, max)
                : findActorsPageOfTypeBefore(targetType, targetId, reactionType, before, beforeId, max);
    }

    /**
     * Per-actor reaction rate, for the abuse brake.
     *
     * <p>Counted from rows rather than from a Redis bucket because this is the durable check: a limiter
     * that lives only in a cache is a limiter that resets when the cache does.
     */
    @Query("""
            SELECT COUNT(r) FROM ReactionEntity r
             WHERE r.actorId = :actorId AND r.createdAt > :since
            """)
    long countByActorSince(@Param("actorId") UUID actorId, @Param("since") Instant since);
}
