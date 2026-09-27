package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.OAuthSignupEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface OAuthSignupRepository extends JpaRepository<OAuthSignupEntity, UUID> {

    Optional<OAuthSignupEntity> findByTicketHash(byte[] ticketHash);

    @Modifying
    @Query("DELETE FROM OAuthSignupEntity s WHERE s.expiresAt < :before")
    int purgeExpiredBefore(@Param("before") Instant before);
}
