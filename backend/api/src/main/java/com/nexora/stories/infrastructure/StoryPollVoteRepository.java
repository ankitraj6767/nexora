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

    /**
     * One current snapshot for a set of polls: [stickerId, optionIndex, count, viewerCount].
     *
     * <p>The own-vote flag must use the same statement as the tally. Reading those separately can show a
     * vote committed by another session against a tally captured before that vote. A null viewer never matches.
     * The result remains one row per populated option, never one row per voter.
     */
    @Query("""
            SELECT v.stickerId, v.optionIndex, COUNT(v),
                   SUM(CASE WHEN v.voterId = :viewerId THEN 1 ELSE 0 END)
              FROM StoryPollVoteEntity v
             WHERE v.stickerId IN :stickerIds
             GROUP BY v.stickerId, v.optionIndex
            """)
    List<Object[]> tally(@Param("stickerIds") Collection<UUID> stickerIds,
                         @Param("viewerId") UUID viewerId);

}
