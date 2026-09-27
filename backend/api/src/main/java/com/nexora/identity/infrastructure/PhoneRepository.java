package com.nexora.identity.infrastructure;

import com.nexora.identity.domain.PhoneEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface PhoneRepository extends JpaRepository<PhoneEntity, UUID> {

    /** The sign-in lookup. Verified rows only, which is where uniqueness holds. */
    @Query("SELECT p FROM PhoneEntity p WHERE p.normalized = :normalized AND p.verifiedAt IS NOT NULL")
    Optional<PhoneEntity> findVerifiedByNormalized(@Param("normalized") String normalized);

    List<PhoneEntity> findByUserId(UUID userId);

    @Query("""
            SELECT p FROM PhoneEntity p
             WHERE p.userId = :userId AND p.verifiedAt IS NOT NULL
             ORDER BY p.verifiedAt DESC
            """)
    List<PhoneEntity> findVerifiedByUserId(@Param("userId") UUID userId);
}
