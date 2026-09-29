package com.nexora.socialgraph.infrastructure;

import com.nexora.socialgraph.domain.BlockEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface BlockRepository extends JpaRepository<BlockEntity, UUID> {

    /**
     * Whether a block exists in <b>either</b> direction.
     *
     * <p>The bidirectional semantics live here, in one query, rather than at the call sites. Two separate
     * one-directional checks would be equivalent right up until somebody wrote only one of them.
     */
    @Query("""
            SELECT COUNT(b) > 0 FROM BlockEntity b
             WHERE (b.blockerId = :a AND b.blockedId = :b)
                OR (b.blockerId = :b AND b.blockedId = :a)
            """)
    boolean existsEitherDirection(@Param("a") UUID a, @Param("b") UUID b);

    /**
     * Which of {@code candidateIds} has a block with {@code viewerId}, in either direction.
     *
     * <p>The batch form, used to strip a feed candidate set before ranking. One query for a whole page.
     */
    @Query("""
            SELECT CASE WHEN b.blockerId = :viewerId THEN b.blockedId ELSE b.blockerId END
              FROM BlockEntity b
             WHERE (b.blockerId = :viewerId AND b.blockedId IN :candidateIds)
                OR (b.blockedId = :viewerId AND b.blockerId IN :candidateIds)
            """)
    List<UUID> findBlockedAmong(@Param("viewerId") UUID viewerId,
                                @Param("candidateIds") Collection<UUID> candidateIds);

    boolean existsByBlockerIdAndBlockedId(UUID blockerId, UUID blockedId);

    /**
     * Which of {@code candidateIds} {@code blockerId} has blocked — one direction only. Backs
     * {@code SocialGraph.blockedByAmong}, whose javadoc says why this is the rare case where direction matters.
     */
    @Query("""
            SELECT b.blockedId FROM BlockEntity b
             WHERE b.blockerId = :blockerId AND b.blockedId IN :candidateIds
            """)
    List<UUID> findBlockedByAmong(@Param("blockerId") UUID blockerId,
                                  @Param("candidateIds") Collection<UUID> candidateIds);

    @Query("""
            SELECT b FROM BlockEntity b
             WHERE b.blockerId = :blockerId
             ORDER BY b.createdAt DESC
            """)
    List<BlockEntity> findByBlocker(@Param("blockerId") UUID blockerId, Limit limit);

    @Modifying
    @Query("DELETE FROM BlockEntity b WHERE b.blockerId = :blockerId AND b.blockedId = :blockedId")
    int delete(@Param("blockerId") UUID blockerId, @Param("blockedId") UUID blockedId);

    @Query("SELECT COUNT(b) FROM BlockEntity b WHERE b.blockerId = :blockerId")
    long countByBlocker(@Param("blockerId") UUID blockerId);
}
