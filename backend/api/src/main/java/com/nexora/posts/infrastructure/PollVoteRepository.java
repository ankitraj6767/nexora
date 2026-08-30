package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.PollVoteEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface PollVoteRepository
        extends JpaRepository<PollVoteEntity, PollVoteEntity.Key> {

    /** Which options this voter has selected in one poll. Empty means they have not voted. */
    @Query("""
            SELECT v.optionId FROM PollVoteEntity v
             WHERE v.pollId = :pollId AND v.voterId = :voterId
            """)
    List<UUID> findOptionIdsFor(@Param("pollId") UUID pollId, @Param("voterId") UUID voterId);

    /**
     * The viewer's selections across several polls, for batched hydration.
     *
     * <p>Returns {@code [pollId, optionId]} rows rather than entities: the caller wants a map from poll to the
     * options chosen, and hydrating entities to read two of their three key components is waste on the feed's
     * hottest path.
     */
    @Query("""
            SELECT v.pollId, v.optionId FROM PollVoteEntity v
             WHERE v.pollId IN :pollIds AND v.voterId = :voterId
            """)
    List<Object[]> findSelectionsAmong(@Param("pollIds") Collection<UUID> pollIds,
                                       @Param("voterId") UUID voterId);

    /**
     * Removes every selection this voter made in one poll.
     *
     * <p>For changing a vote. Returns the count so the caller can move the distinct-voter total by the right
     * amount — one, if they had voted at all, regardless of how many options they had selected.
     */
    @Modifying
    @Query("DELETE FROM PollVoteEntity v WHERE v.pollId = :pollId AND v.voterId = :voterId")
    int deleteVotesBy(@Param("pollId") UUID pollId, @Param("voterId") UUID voterId);
}
