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
