package com.nexora.search.infrastructure;

import com.nexora.search.domain.QueryLogEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Repository
public interface QueryLogRepository extends JpaRepository<QueryLogEntity, UUID> {

    /**
     * Zero-result query groups, most frequent first.
     *
     * <p>The only read this table exists for. Grouped by hash, so identical queries collapse — which is
     * exactly what the hash makes possible and the reason the text is not stored. A group with a high count is
     * either a gap in the index or a set of people looking for something we have and cannot surface.
     *
     * <p>Returns counts and lengths, never text, because there is no text to return.
     */
    @Query(value = """
            SELECT encode(query_hash, 'hex') AS query_hash,
                   count(*)                  AS occurrences,
                   max(query_length)         AS query_length,
                   max(created_at)           AS last_seen
              FROM search_query_log
             WHERE result_count = 0
               AND created_at >= :since
             GROUP BY query_hash
             ORDER BY count(*) DESC
             LIMIT :limit
            """, nativeQuery = true)
    List<ZeroResultGroup> findZeroResultGroups(@Param("since") Instant since,
                                               @Param("limit") int limit);

    @Query("""
            SELECT AVG(q.resultCount) FROM QueryLogEntity q
            WHERE q.searchType = :searchType AND q.createdAt >= :since
            """)
    Double averageResultCount(@Param("searchType") String searchType,
                              @Param("since") Instant since);

    @Query("""
            SELECT q FROM QueryLogEntity q
            WHERE q.createdAt >= :since
            ORDER BY q.createdAt DESC
            """)
    List<QueryLogEntity> findSince(@Param("since") Instant since, Limit limit);

    /** Projection for the zero-result report. */
    interface ZeroResultGroup {
        String getQueryHash();

        long getOccurrences();

        int getQueryLength();

        Instant getLastSeen();
    }
}
