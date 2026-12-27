package com.nexora.stories.infrastructure;

import com.nexora.stories.domain.StoryPollVoteEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Story poll votes: one per (sticker, voter), tallied by GROUP BY at read time. */
@Repository
public interface StoryPollVoteRepository
        extends JpaRepository<StoryPollVoteEntity, StoryPollVoteEntity.Key> {

    /** Serialize the caller's choice for one poll, without blocking unrelated voters. */
    @Query(value = """
            SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(
                concat('nexora:stories:poll-voter:v1:', CAST(:stickerId AS text), ':', CAST(:voterId AS text)), 0))
            """, nativeQuery = true)
    Integer lockVoter(@Param("stickerId") UUID stickerId, @Param("voterId") UUID voterId);

    @Query("SELECT v FROM StoryPollVoteEntity v WHERE v.stickerId = :stickerId AND v.voterId = :voterId")
    Optional<StoryPollVoteEntity> find(@Param("stickerId") UUID stickerId, @Param("voterId") UUID voterId);

    /** The viewer's own votes among a set of polls. One query for a whole story set. */
    @Query("SELECT v FROM StoryPollVoteEntity v WHERE v.voterId = :voterId AND v.stickerId IN :stickerIds")
    List<StoryPollVoteEntity> findOwnAmong(@Param("voterId") UUID voterId,
                                           @Param("stickerIds") Collection<UUID> stickerIds);

    /**
     * Tallies for a set of polls, as {@code [stickerId, optionIndex, count]} rows.
     *
     * <p>A projection rather than entities so a popular poll is one row per option, not one per voter.
     */
    @Query("""
            SELECT v.stickerId, v.optionIndex, COUNT(v) FROM StoryPollVoteEntity v
             WHERE v.stickerId IN :stickerIds
             GROUP BY v.stickerId, v.optionIndex
            """)
    List<Object[]> tally(@Param("stickerIds") Collection<UUID> stickerIds);
}
