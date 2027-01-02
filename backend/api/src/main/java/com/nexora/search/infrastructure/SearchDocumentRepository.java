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
              AND (:verifiedOnly = false OR d.verified)
              AND (:kind = 'ANY'
                   OR (:kind = 'PROFESSIONAL' AND d.account_kind IS NOT NULL)
                   OR d.account_kind = :kind)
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
                                           @Param("verifiedOnly") boolean verifiedOnly,
                                           @Param("kind") String kind,
                                           @Param("candidates") int candidates);

    /**
     * The typo fallback for people: trigram similarity on the display name as well as the handle.
     *
     * <p>Run only when {@link #searchUsers} found nothing, and that ordering is the point. The primary query
     * already tolerates a mistyped <em>handle</em>; this catches "priya shrma" for "Priya Sharma", which neither a
     * word match nor a handle prefix can. Run unconditionally it would pad every good result list with
     * look-alike names — which is how a search for one person starts suggesting strangers.
     *
     * <p>{@code %} is pg_trgm's similarity operator (threshold {@code pg_trgm.similarity_threshold}, 0.3 by
     * default), which is what lets {@code search_document_title_trgm_idx} and
     * {@code search_document_handle_trgm_idx} answer it. pg_trgm folds case itself.
     */
    @Query(value = """
            SELECT * FROM search_document d
            WHERE d.entity_type = 'USER'
              AND (d.title % :term OR d.handle % :term)
              AND (:excludeOwner IS NULL OR d.owner_id <> CAST(:excludeOwner AS uuid))
              AND (:verifiedOnly = false OR d.verified)
              AND (:kind = 'ANY'
                   OR (:kind = 'PROFESSIONAL' AND d.account_kind IS NOT NULL)
                   OR d.account_kind = :kind)
            ORDER BY
                greatest(similarity(coalesce(d.title, ''), :term),
                         similarity(coalesce(d.handle, ''), :term)) DESC,
                d.popularity DESC,
                d.entity_id DESC
            LIMIT :candidates
            """, nativeQuery = true)
    List<SearchDocumentEntity> searchUsersFuzzy(@Param("term") String term,
                                                @Param("excludeOwner") String excludeOwnerId,
                                                @Param("verifiedOnly") boolean verifiedOnly,
                                                @Param("kind") String kind,
                                                @Param("candidates") int candidates);

    /** Exact existing ranking, with a deterministic complete tie and optional current membership recheck. */
    @Query(value = """
            SELECT * FROM search_document d
            WHERE d.entity_type = 'USER'
              AND (
                    d.search_vector @@ plainto_tsquery('simple', :term)
                 OR d.handle LIKE :prefix
                 OR (length(:term) >= 3 AND similarity(d.handle, :term) > 0.3)
              )
              AND (:excludeOwner IS NULL OR d.owner_id <> CAST(:excludeOwner AS uuid))
              AND (:restrictIds = false OR d.entity_id IN (:ids))
              AND (:verifiedOnly = false OR d.verified)
              AND (:kind = 'ANY'
                   OR (:kind = 'PROFESSIONAL' AND d.account_kind IS NOT NULL)
                   OR d.account_kind = :kind)
            ORDER BY
                (d.handle = lower(:term)) DESC,
                (d.handle LIKE :prefix) DESC,
                ts_rank(d.search_vector, plainto_tsquery('simple', :term)) DESC,
                d.popularity DESC,
                d.created_at DESC, d.entity_id DESC
            LIMIT :candidates
            """, nativeQuery = true)
    List<SearchDocumentEntity> searchUsersSnapshot(@Param("term") String term,
                                           @Param("prefix") String handlePrefix,
                                           @Param("excludeOwner") String excludeOwnerId,
                                           @Param("verifiedOnly") boolean verifiedOnly,
                                           @Param("kind") String kind,
                                           @Param("restrictIds") boolean restrictIds,
                                           @Param("ids") Collection<UUID> ids,
                                           @Param("candidates") int candidates);

    @Query(value = """
            SELECT * FROM search_document d
            WHERE d.entity_type = 'USER'
              AND (d.title % :term OR d.handle % :term)
              AND (:excludeOwner IS NULL OR d.owner_id <> CAST(:excludeOwner AS uuid))
              AND (:restrictIds = false OR d.entity_id IN (:ids))
              AND (:verifiedOnly = false OR d.verified)
              AND (:kind = 'ANY'
                   OR (:kind = 'PROFESSIONAL' AND d.account_kind IS NOT NULL)
                   OR d.account_kind = :kind)
            ORDER BY
                greatest(similarity(coalesce(d.title, ''), :term),
                         similarity(coalesce(d.handle, ''), :term)) DESC,
                d.popularity DESC,
                d.entity_id DESC
            LIMIT :candidates
            """, nativeQuery = true)
    List<SearchDocumentEntity> searchUsersFuzzySnapshot(@Param("term") String term,
                                                @Param("excludeOwner") String excludeOwnerId,
                                                @Param("verifiedOnly") boolean verifiedOnly,
                                                @Param("kind") String kind,
                                                @Param("restrictIds") boolean restrictIds,
                                           @Param("ids") Collection<UUID> ids,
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
    /**
     * <h2>Filters and keyset</h2>
     * {@code since}/{@code until} bound {@code created_at} (sentinels rather than nulls when unbounded, because a
     * null timestamp bind has no type PostgreSQL can infer), and {@code :media} is one of
     * {@code ANY | WITH | WITHOUT | VIDEO} against {@code media_kind} (V1065). The Videos tab is this query with
     * {@code VIDEO}, so a short video's companion post and a regular video post are found by the same predicate
     * and gated by the same gate.
     *
     * <p>Ordered by {@code (rank, entity_id)}, both descending, and paged by keyset on that pair. The rank is a
     * pure function of the document text and the query, so it is stable between pages; popularity is not, which
     * is why it is no longer a tiebreaker — a tiebreaker that moves between two requests is how a cursor repeats
     * or skips a row. Ids are UUIDv7, so the tiebreak is newest-first. {@code :first} short-circuits the keyset
     * predicate on the first page.
     *
     * <p>The rank is compared as {@code real}, the type {@code ts_rank} returns, so a value carried through the
     * cursor as a double compares exactly equal to the row it came from.
     */
    @Query(value = """
            SELECT * FROM search_document d
            WHERE d.entity_type = 'POST'
              AND d.search_vector @@ plainto_tsquery('simple', :term)
              AND d.audience IN ('PUBLIC', 'FOLLOWERS', 'FRIENDS')
              AND (:excludeOwner IS NULL OR d.owner_id <> CAST(:excludeOwner AS uuid))
              AND d.created_at >= :since AND d.created_at < :until
              AND (:media = 'ANY'
                   OR (:media = 'WITH' AND d.media_kind IS NOT NULL)
                   OR (:media = 'WITHOUT' AND d.media_kind IS NULL)
                   OR (:media = 'VIDEO' AND d.media_kind IN ('VIDEO', 'SHORT_VIDEO')))
              AND (:first
                   OR ts_rank(d.search_vector, plainto_tsquery('simple', :term)) < CAST(:afterRank AS real)
                   OR (ts_rank(d.search_vector, plainto_tsquery('simple', :term)) = CAST(:afterRank AS real)
                       AND d.entity_id < CAST(:afterId AS uuid)))
            ORDER BY
                ts_rank(d.search_vector, plainto_tsquery('simple', :term)) DESC,
                d.entity_id DESC
            LIMIT :candidates
            """, nativeQuery = true)
    List<SearchDocumentEntity> searchPostsByRelevance(@Param("term") String term,
                                                      @Param("excludeOwner") String excludeOwnerId,
                                                      @Param("since") Instant since,
                                                      @Param("until") Instant until,
                                                      @Param("media") String media,
                                                      @Param("first") boolean first,
                                                      @Param("afterRank") double afterRank,
                                                      @Param("afterId") String afterId,
                                                      @Param("candidates") int candidates);

    /**
     * The same candidate set as {@link #searchPostsByRelevance}, newest first.
     *
     * <p>Keyed on {@code created_at} truncated to milliseconds, because that is the precision a cursor carries
     * ({@code Cursor.ofInstant}). Comparing the microsecond column against a millisecond bound would skip every
     * row that shares the last row's millisecond but sorts after it.
     */
    @Query(value = """
            SELECT * FROM search_document d
            WHERE d.entity_type = 'POST'
              AND d.search_vector @@ plainto_tsquery('simple', :term)
              AND d.audience IN ('PUBLIC', 'FOLLOWERS', 'FRIENDS')
              AND (:excludeOwner IS NULL OR d.owner_id <> CAST(:excludeOwner AS uuid))
              AND d.created_at >= :since AND d.created_at < :until
              AND (:media = 'ANY'
                   OR (:media = 'WITH' AND d.media_kind IS NOT NULL)
                   OR (:media = 'WITHOUT' AND d.media_kind IS NULL)
                   OR (:media = 'VIDEO' AND d.media_kind IN ('VIDEO', 'SHORT_VIDEO')))
              AND (:first
                   OR date_trunc('milliseconds', d.created_at) < :afterAt
                   OR (date_trunc('milliseconds', d.created_at) = :afterAt
                       AND d.entity_id < CAST(:afterId AS uuid)))
            ORDER BY
                date_trunc('milliseconds', d.created_at) DESC,
                d.entity_id DESC
            LIMIT :candidates
            """, nativeQuery = true)
    List<SearchDocumentEntity> searchPostsByRecency(@Param("term") String term,
                                                    @Param("excludeOwner") String excludeOwnerId,
                                                    @Param("since") Instant since,
                                                    @Param("until") Instant until,
                                                    @Param("media") String media,
                                                    @Param("first") boolean first,
                                                    @Param("afterAt") Instant afterAt,
                                                    @Param("afterId") String afterId,
                                                    @Param("candidates") int candidates);

    /**
     * One post document's rank for a query, as the relevance keyset carries it.
     *
     * <p>A second, primary-key read for the last candidate of a page rather than a rank column on every
     * candidate: the entity mapping is the table's columns, and one indexed lookup per page is cheaper than a
     * parallel projection type for the whole candidate set.
     */
    @Query(value = """
            SELECT CAST(ts_rank(d.search_vector, plainto_tsquery('simple', :term)) AS float8)
              FROM search_document d
             WHERE d.entity_type = 'POST' AND d.entity_id = :entityId
            """, nativeQuery = true)
    Optional<Double> postRank(@Param("term") String term, @Param("entityId") UUID entityId);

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
     * The typo fallback for hashtags, run only when the prefix match found nothing.
     *
     * <p>{@code #photgraphy} has no prefix match and plainly means {@code #photography}. Trigram similarity via
     * pg_trgm's {@code %} operator, answered by {@code search_document_title_trgm_idx}; most similar first, then
     * the more used.
     */
    @Query(value = """
            SELECT * FROM search_document d
            WHERE d.entity_type = 'HASHTAG'
              AND d.title % :term
            ORDER BY similarity(d.title, :term) DESC, d.popularity DESC, d.title
            LIMIT :candidates
            """, nativeQuery = true)
    List<SearchDocumentEntity> searchHashtagsFuzzy(@Param("term") String term,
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
