package com.nexora.posts.infrastructure;

import com.nexora.posts.domain.BookmarkEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface BookmarkRepository extends JpaRepository<BookmarkEntity, BookmarkEntity.Key> {

    @Query("SELECT b FROM BookmarkEntity b WHERE b.userId = :userId AND b.postId = :postId")
    Optional<BookmarkEntity> find(@Param("userId") UUID userId, @Param("postId") UUID postId);

    /**
     * Which of these posts the viewer has saved. One query.
     *
     * <p>Exists so a feed page can render the save button in its correct state without asking per post, which
     * is the N+1 that would make the field unaffordable and therefore make it get dropped — and a save button
     * that always renders "unsaved" is worse than none, because it invites the user to save something twice.
     */
    @Query("""
            SELECT b.postId FROM BookmarkEntity b
             WHERE b.userId = :userId AND b.postId IN :postIds
            """)
    List<UUID> findSavedAmong(@Param("userId") UUID userId,
                              @Param("postIds") Collection<UUID> postIds);

    // ------------------------------------------------------------------ the owner's list
    //
    // Newest saved first, matching posts_bookmark_user_recent_idx (user_id, created_at DESC).
    //
    // Split first-page / next-page rather than one query with `(:before IS NULL OR …)`: that form sends an
    // untyped null PostgreSQL refuses to infer a type for, so the endpoint 500s on its first page and works on
    // every page after it. PostRepository, ReportRepository and MediaAssetRepository all carry this note.

    @Query("""
            SELECT b FROM BookmarkEntity b
             WHERE b.userId = :userId
             ORDER BY b.createdAt DESC, b.postId DESC
            """)
    List<BookmarkEntity> findPageFirst(@Param("userId") UUID userId, Limit limit);

    @Query("""
            SELECT b FROM BookmarkEntity b
             WHERE b.userId = :userId
               AND (b.createdAt < :before OR (b.createdAt = :before AND b.postId < :beforePostId))
             ORDER BY b.createdAt DESC, b.postId DESC
            """)
    List<BookmarkEntity> findPageAfter(@Param("userId") UUID userId,
                                       @Param("before") Instant before,
                                       @Param("beforePostId") UUID beforePostId,
                                       Limit limit);

    @Query("""
            SELECT b FROM BookmarkEntity b
             WHERE b.userId = :userId AND b.collection = :collection
             ORDER BY b.createdAt DESC, b.postId DESC
            """)
    List<BookmarkEntity> findInCollectionFirst(@Param("userId") UUID userId,
                                               @Param("collection") String collection,
                                               Limit limit);

    @Query("""
            SELECT b FROM BookmarkEntity b
             WHERE b.userId = :userId AND b.collection = :collection
               AND (b.createdAt < :before OR (b.createdAt = :before AND b.postId < :beforePostId))
             ORDER BY b.createdAt DESC, b.postId DESC
            """)
    List<BookmarkEntity> findInCollectionAfter(@Param("userId") UUID userId,
                                               @Param("collection") String collection,
                                               @Param("before") Instant before,
                                               @Param("beforePostId") UUID beforePostId,
                                               Limit limit);

    /**
     * Dispatches on the two optional inputs.
     *
     * <p>Four queries rather than two, for the untyped-null reason above. A null {@code collection} means
     * "every collection", not "the default one" — the default collection is selected with the dedicated
     * {@link #findInDefaultCollectionFirst} pair, because {@code collection = null} is never true in SQL and a
     * caller passing null to the filtered query would silently get an empty page.
     */
    default List<BookmarkEntity> findPage(UUID userId, String collection, Instant before,
                                          UUID beforePostId, Limit limit) {
        boolean firstPage = before == null || beforePostId == null;
        if (collection == null) {
            return firstPage
                    ? findPageFirst(userId, limit)
                    : findPageAfter(userId, before, beforePostId, limit);
        }
        return firstPage
                ? findInCollectionFirst(userId, collection, limit)
                : findInCollectionAfter(userId, collection, before, beforePostId, limit);
    }

    /**
     * The default (unlabelled) collection.
     *
     * <p>A separate pair because {@code collection = :collection} with a null parameter matches nothing —
     * {@code NULL = NULL} is unknown, not true. Folding this into {@link #findPage} by passing null would
     * return an empty list for the collection that holds most of a person's bookmarks, which is the kind of
     * bug that reads as "my saved posts disappeared".
     */
    @Query("""
            SELECT b FROM BookmarkEntity b
             WHERE b.userId = :userId AND b.collection IS NULL
             ORDER BY b.createdAt DESC, b.postId DESC
            """)
    List<BookmarkEntity> findInDefaultCollectionFirst(@Param("userId") UUID userId, Limit limit);

    @Query("""
            SELECT b FROM BookmarkEntity b
             WHERE b.userId = :userId AND b.collection IS NULL
               AND (b.createdAt < :before OR (b.createdAt = :before AND b.postId < :beforePostId))
             ORDER BY b.createdAt DESC, b.postId DESC
            """)
    List<BookmarkEntity> findInDefaultCollectionAfter(@Param("userId") UUID userId,
                                                      @Param("before") Instant before,
                                                      @Param("beforePostId") UUID beforePostId,
                                                      Limit limit);

    default List<BookmarkEntity> findDefaultCollectionPage(UUID userId, Instant before,
                                                           UUID beforePostId, Limit limit) {
        return before == null || beforePostId == null
                ? findInDefaultCollectionFirst(userId, limit)
                : findInDefaultCollectionAfter(userId, before, beforePostId, limit);
    }

    @Query("SELECT COUNT(b) FROM BookmarkEntity b WHERE b.userId = :userId")
    long countForUser(@Param("userId") UUID userId);

    /**
     * The owner's collections with a count each, most-used first.
     *
     * <p>Returns {@code Object[]} rows rather than a projection interface because the default collection is a
     * {@code null} label, and a Spring Data projection over a nullable grouping key is more machinery than one
     * cast at the single call site. The unlabelled group is included and the service renders it as the default.
     */
    @Query("""
            SELECT b.collection, COUNT(b) FROM BookmarkEntity b
             WHERE b.userId = :userId
             GROUP BY b.collection
             ORDER BY COUNT(b) DESC
            """)
    List<Object[]> countByCollection(@Param("userId") UUID userId);

    /**
     * Renames a collection across the owner's rows.
     *
     * <p>The cost of storing the collection as a label rather than as its own table. Bounded by how many posts
     * one person has saved into one collection, and scoped to {@code user_id} so it can never touch another
     * account's bookmarks.
     */
    @org.springframework.data.jpa.repository.Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("""
            UPDATE BookmarkEntity b SET b.collection = :newName
             WHERE b.userId = :userId AND b.collection = :oldName
            """)
    int renameCollection(@Param("userId") UUID userId,
                         @Param("oldName") String oldName,
                         @Param("newName") String newName);
}
