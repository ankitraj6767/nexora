package com.nexora.search.infrastructure;

import com.nexora.search.domain.TrendingEntity;
import org.springframework.data.domain.Limit;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface TrendingRepository extends JpaRepository<TrendingEntity, UUID> {

    @Query("""
            SELECT t FROM TrendingEntity t
            WHERE t.scope = 'GLOBAL'
            ORDER BY t.velocity DESC, t.volume DESC
            """)
    List<TrendingEntity> findGlobal(Limit limit);

    /**
     * Country-scoped terms, falling back to nothing rather than to global.
     *
     * <p>No fallback on purpose. Showing global trends under a country heading is a small lie that makes a
     * launch look more complete than it is, and it is the kind that survives into production because it is
     * indistinguishable from working. An empty country list plus {@code computedAt} lets the client say
     * "not available for your region yet".
     */
    @Query("""
            SELECT t FROM TrendingEntity t
            WHERE t.scope = 'COUNTRY' AND t.countryCode = :countryCode
            ORDER BY t.velocity DESC, t.volume DESC
            """)
    List<TrendingEntity> findForCountry(@Param("countryCode") String countryCode, Limit limit);

    @Query("SELECT MAX(t.computedAt) FROM TrendingEntity t")
    Optional<Instant> lastComputedAt();

    /**
     * Clears the previous generation.
     *
     * <p>Called immediately before inserting the new one, in the same transaction. Doing it in two
     * transactions would leave a window where the trending list is empty, which readers would see as
     * "nothing is trending" — a wrong answer served confidently, rather than a stale one served briefly.
     */
    @Modifying
    @Query("DELETE FROM TrendingEntity t WHERE t.scope = :scope")
    int deleteScope(@Param("scope") String scope);
}
