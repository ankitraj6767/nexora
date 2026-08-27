package com.nexora.identity.infrastructure;

import com.nexora.identity.domain.EmailEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface EmailRepository extends JpaRepository<EmailEntity, UUID> {

    /**
     * Finds a <b>verified</b> address by its folded form.
     *
     * <p>Only verified rows, because that is where uniqueness holds. This is the login lookup: an
     * unverified duplicate must never resolve to someone else's account.
     */
    @Query("SELECT e FROM EmailEntity e WHERE e.normalized = :normalized AND e.verifiedAt IS NOT NULL")
    Optional<EmailEntity> findVerifiedByNormalized(@Param("normalized") String normalized);

    /**
     * Any row for a folded address, verified or not.
     *
     * <p>Used at signup to decide whether to send "welcome, confirm your address" or "someone tried to
     * sign up with your address" — while the API returns an identical {@code 202} either way, so the
     * caller learns nothing ({@code THREAT_MODEL.md} T-16).
     */
    List<EmailEntity> findByNormalized(String normalized);

    List<EmailEntity> findByUserId(UUID userId);

    @Query("SELECT e FROM EmailEntity e WHERE e.userId = :userId AND e.primary = true")
    Optional<EmailEntity> findPrimaryByUserId(@Param("userId") UUID userId);

    /** Contact discovery. Matches on the peppered hash; the plaintext is never a query input. */
    @Query("""
            SELECT e FROM EmailEntity e
             WHERE e.lookupHash IN :hashes
               AND e.verifiedAt IS NOT NULL
            """)
    List<EmailEntity> findVerifiedByLookupHashIn(@Param("hashes") java.util.Collection<byte[]> hashes);

    @Query("SELECT COUNT(e) > 0 FROM EmailEntity e WHERE e.userId = :userId AND e.verifiedAt IS NOT NULL")
    boolean hasVerifiedEmail(@Param("userId") UUID userId);
}
