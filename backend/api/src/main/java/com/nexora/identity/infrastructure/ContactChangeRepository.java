package com.nexora.identity.infrastructure;

import com.nexora.identity.domain.ContactChangeEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.UUID;

@Repository
public interface ContactChangeRepository extends JpaRepository<ContactChangeEntity, UUID> {

    /**
     * When this account last completed a change on this channel.
     *
     * <p>The cooling period's only input, and a {@code MAX} rather than a fetch because nothing needs the row
     * itself — a single timestamp keeps the query served entirely by
     * {@code identity_contact_change_user_completed_idx}.
     *
     * @return null when the account has never completed a change, which is the common case and is what makes
     *         the first change free
     */
    @Query("""
            SELECT MAX(c.completedAt) FROM ContactChangeEntity c
             WHERE c.userId = :userId
               AND c.channel = :channel
               AND c.completedAt IS NOT NULL
            """)
    Instant lastCompletedAt(@Param("userId") UUID userId, @Param("channel") String channel);

    /**
     * How many accounts have requested a change to this address recently.
     *
     * <p>Not used by the change flow itself, and present because it is the signal the flow cannot see: one
     * address being the target of changes from several accounts is takeover consolidation, and it is invisible
     * from inside any single account's rate limit. Served by
     * {@code identity_contact_change_new_hash_idx}.
     */
    @Query("""
            SELECT COUNT(DISTINCT c.userId) FROM ContactChangeEntity c
             WHERE c.newLookupHash = :newLookupHash
               AND c.requestedAt >= :since
            """)
    long countDistinctAccountsTargeting(@Param("newLookupHash") byte[] newLookupHash,
                                        @Param("since") Instant since);
}
