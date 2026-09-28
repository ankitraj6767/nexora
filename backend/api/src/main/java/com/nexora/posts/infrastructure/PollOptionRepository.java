package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.PollOptionEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

@Repository
public interface PollOptionRepository extends JpaRepository<PollOptionEntity, UUID> {

    /** One poll's options in the author's order. */
    @Query("SELECT o FROM PollOptionEntity o WHERE o.pollId = :pollId ORDER BY o.sortOrder, o.id")
    List<PollOptionEntity> findByPollIdOrdered(@Param("pollId") UUID pollId);

    /** Options for several polls, ordered, for batched feed hydration. */
    @Query("""
            SELECT o FROM PollOptionEntity o
             WHERE o.pollId IN :pollIds
             ORDER BY o.pollId, o.sortOrder, o.id
            """)
    List<PollOptionEntity> findByPollIdInOrdered(@Param("pollIds") Collection<UUID> pollIds);

    /**
     * Whether an option belongs to a poll.
     *
     * <p>Exists because the schema cannot express it. {@code posts_poll_vote} has a foreign key to
     * {@code posts_poll(id)} and another to {@code posts_poll_option(id)}, but nothing ties the two together —
     * so a vote naming poll A and an option belonging to poll B satisfies every constraint. That would let a
     * caller inflate an option on a poll they are not voting in.
     */
    @Query("""
            SELECT COUNT(o) > 0 FROM PollOptionEntity o
             WHERE o.id = :optionId AND o.pollId = :pollId
            """)
    boolean belongsToPoll(@Param("optionId") UUID optionId, @Param("pollId") UUID pollId);

    /** Atomic per-option counter. See {@link PollOptionEntity#getVoteCount()} for why it is not a setter. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
            UPDATE posts_poll_option
               SET vote_count = GREATEST(0, vote_count + :delta)
             WHERE id = :optionId
            """, nativeQuery = true)
    int adjustVoteCount(@Param("optionId") UUID optionId, @Param("delta") int delta);
}
