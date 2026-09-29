package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.PostEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.Repository;
import org.springframework.data.repository.query.Param;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * An event's discussion thread (V1062): the posts carrying its {@code event_id}, newest first.
 *
 * <p>Its own repository rather than more methods on {@link PostRepository}, because the thread is its own read
 * path with its own index ({@code posts_post_event_thread_idx}) and nothing else reads by {@code event_id}.
 * Split first-page / next-page for the untyped-null reason {@link PostRepository} documents on the author
 * timeline. Keyset on {@code (created_at, id)} so two entries written in the same instant cannot be skipped.
 */
@org.springframework.stereotype.Repository
public interface EventDiscussionRepository extends Repository<PostEntity, UUID> {

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.eventId = :eventId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findThreadFirstPage(@Param("eventId") UUID eventId, Limit limit);

    @Query("""
            SELECT p FROM PostEntity p
             WHERE p.eventId = :eventId
               AND p.deletedAt IS NULL
               AND p.state = 'PUBLISHED'
               AND p.archivedAt IS NULL
               AND (p.createdAt < :createdAt OR (p.createdAt = :createdAt AND p.id < :id))
             ORDER BY p.createdAt DESC, p.id DESC
            """)
    List<PostEntity> findThreadAfter(@Param("eventId") UUID eventId,
                                     @Param("createdAt") Instant createdAt,
                                     @Param("id") UUID id,
                                     Limit limit);
}
