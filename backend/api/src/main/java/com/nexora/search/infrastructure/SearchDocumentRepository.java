package com.nexora.search.infrastructure;

import com.nexora.search.domain.SearchDocumentEntity;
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

/**
 * Reads and writes the search index.
 *
 * <h2>Why the search queries are native SQL</h2>
 * They use {@code tsvector} matching, {@code ts_rank} and trigram similarity, none of which JPQL can
 * express. Writing them in JPQL would mean either giving up ranking — returning matches in arbitrary
 * order, which is not search — or ranking in Java after fetching everything, which is worse than not
 * having search. The queries are parameterised throughout; no fragment of user input is concatenated.
 *
 * <h2>The two-stage shape every query has</h2>
 * Each read over-fetches: it asks for more candidates than the caller wants. That is deliberate, because
 * the privacy gate runs afterwards in {@code SearchService} and drops rows, so a query returning exactly
 * {@code limit} rows would produce a short page whenever anything was filtered — and a search that returns
 * three results for a query with twenty matches looks broken.
 */
@Repository
public interface SearchDocumentRepository
        extends JpaRepository<SearchDocumentEntity, SearchDocumentEntity.Key> {

    @Query("""
            SELECT d FROM SearchDocumentEntity d
            WHERE d.entityType = :entityType AND d.entityId = :entityId
            """)
    Optional<SearchDocumentEntity> find(@Param("entityType") String entityType,
                                        @Param("entityId") UUID entityId);

    /**
     * Full-text search across people.
     *
     * <p>Three match paths, unioned by the {@code OR}, and each earns its place:
     *
     * <ul>
     *   <li>{@code search_vector @@ query} — the word match. Finds "Priya Sharma" for "sharma".</li>
     *   <li>{@code handle LIKE prefix} — the autocomplete match. Somebody typing "ank" means
     *       {@code @ankitraj}, and a word-match index cannot answer a prefix.</li>
     *   <li>{@code similarity(handle, term)} — the typo match. Finds {@code @ankitraj} for "ankitrag",
     *       which is the single most common way a handle is mistyped.</li>
     * </ul>
     *
     * <p>Ordering puts an exact handle match first unconditionally. Somebody who types a full handle knows
     * exactly who they want, and ranking that by text relevance against a thousand display names is how a
     * search box fails at its easiest case.
     */
    @Query(value = """
            SELECT * FROM search_document d
            WHERE d.entity_type = 'USER'
              AND (
                    d.search_vector @@ plainto_tsquery('simple', :term)
                 OR d.handle LIKE :prefix
                 OR (length(:term) >= 3 AND similarity(d.handle, :term) > 0.3)
              )
              AND (:excludeOwner IS NULL OR d.owner_id <> CAST(:excludeOwner AS uuid))
            ORDER BY
                (d.handle = lower(:term)) DESC,
                (d.handle LIKE :prefix) DESC,
                ts_rank(d.search_vector, plainto_tsquery('simple', :term)) DESC,
                d.popularity DESC,
                d.created_at DESC
            LIMIT :candidates
            """, nativeQuery = true)
    List<SearchDocumentEntity> searchUsers(@Param("term") String term,
                                           @Param("prefix") String handlePrefix,
                                           @Param("excludeOwner") String excludeOwnerId,
                                           @Param("candidates") int candidates);

    /**
     * Full-text search across posts.
     *
     * <p>The audience pre-filter is in the {@code IN} clause rather than left to the gate. It is not the
     * authorization — the gate still runs on everything returned — but excluding {@code PRIVATE} and
     * {@code CLOSE_FRIENDS} index-side means the gate is not handed thousands of rows it will certainly
     * reject, which is the difference between a search that responds in 40 ms and one that scans the index.
     *
     * <p>Freshness is in the ordering because a search over posts is usually a search for something recent.
     * It is a tiebreaker rather than the primary sort: ordering purely by recency would make the newest
     * irrelevant post beat the perfect match from last week.
     */
    @Query(value = """
            SELECT * FROM search_document d
            WHERE d.entity_type = 'POST'
              AND d.search_vector @@ plainto_tsquery('simple', :term)
              AND d.audience IN ('PUBLIC', 'FOLLOWERS', 'FRIENDS')
              AND (:excludeOwner IS NULL OR d.owner_id <> CAST(:excludeOwner AS uuid))
            ORDER BY
                ts_rank(d.search_vector, plainto_tsquery('simple', :term)) DESC,
                d.popularity DESC,
                d.created_at DESC
            LIMIT :candidates
            """, nativeQuery = true)
    List<SearchDocumentEntity> searchPosts(@Param("term") String term,
                                           @Param("excludeOwner") String excludeOwnerId,
                                           @Param("candidates") int candidates);

    /**
     * Hashtags by prefix and popularity.
     *
     * <p>Prefix rather than full-text: a hashtag is one token, and somebody typing {@code #photo} wants
     * {@code #photography} — which {@code plainto_tsquery} would not match, because they are different
     * words.
     */
    @Query(value = """
            SELECT * FROM search_document d
            WHERE d.entity_type = 'HASHTAG'
              AND d.title LIKE :prefix
            ORDER BY d.popularity DESC, d.title
            LIMIT :candidates
            """, nativeQuery = true)
    List<SearchDocumentEntity> searchHashtags(@Param("prefix") String prefix,
                                              @Param("candidates") int candidates);

    /**
     * Handle autocomplete: prefix only, no ranking beyond popularity.
     *
     * <p>Separate from {@link #searchUsers} because an autocomplete has a different contract. It runs on
     * every keystroke, so it must be cheap and must never surprise — a fuzzy match that replaces what
     * somebody is halfway through typing is worse than no suggestion at all.
     */
    @Query(value = """
            SELECT * FROM search_document d
            WHERE d.entity_type = 'USER'
              AND d.handle LIKE :prefix
              AND (:excludeOwner IS NULL OR d.owner_id <> CAST(:excludeOwner AS uuid))
            ORDER BY d.popularity DESC, length(d.handle), d.handle
            LIMIT :candidates
            """, nativeQuery = true)
    List<SearchDocumentEntity> suggestHandles(@Param("prefix") String prefix,
                                              @Param("excludeOwner") String excludeOwnerId,
                                              @Param("candidates") int candidates);

    /**
     * Removes a document.
     *
     * <p>Called when the underlying thing is deleted or becomes unfindable. A deleted post that stays in the
     * index is worse than one that was never indexed: the gate drops it from results, so it is invisible and
     * still costs a row and a candidate slot on every query.
     */
    @Modifying
    @Query("DELETE FROM SearchDocumentEntity d WHERE d.entityType = :entityType "
            + "AND d.entityId = :entityId")
    int remove(@Param("entityType") String entityType, @Param("entityId") UUID entityId);

    /**
     * Removes every document owned by an account.
     *
     * <p>Used by the deletion saga and by deactivation. One query rather than a per-document loop, because
     * an account with ten thousand posts must not become ten thousand statements inside a saga step that
     * has to be resumable.
     */
    @Modifying
    @Query("DELETE FROM SearchDocumentEntity d WHERE d.ownerId = :ownerId")
    int removeAllOwnedBy(@Param("ownerId") UUID ownerId);

    @Query("SELECT COUNT(d) FROM SearchDocumentEntity d WHERE d.entityType = :entityType")
    long countByType(@Param("entityType") String entityType);

    /**
     * Documents last indexed before a cutoff, for the reconciliation job.
     *
     * <p>The job's purpose is to report drift, not to hide it. An index built from events is eventually
     * consistent by design, and the only way to know whether "eventually" is holding is to compare it
     * against the owning tables periodically.
     */
    @Query("""
            SELECT d FROM SearchDocumentEntity d
            WHERE d.entityType = :entityType AND d.indexedAt < :before
            ORDER BY d.indexedAt
            """)
    List<SearchDocumentEntity> findStale(@Param("entityType") String entityType,
                                         @Param("before") Instant before,
                                         org.springframework.data.domain.Limit limit);

    @Query("SELECT d FROM SearchDocumentEntity d WHERE d.entityType = :entityType "
            + "AND d.entityId IN :ids")
    List<SearchDocumentEntity> findAllOfType(@Param("entityType") String entityType,
                                             @Param("ids") Collection<UUID> ids);
}
