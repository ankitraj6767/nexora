package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.OAuthIdentityEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface OAuthIdentityRepository extends JpaRepository<OAuthIdentityEntity, UUID> {

    @Query("SELECT o FROM OAuthIdentityEntity o WHERE o.provider = :provider AND o.subject = :subject")
    Optional<OAuthIdentityEntity> findByProviderAndSubject(@Param("provider") String provider,
                                                           @Param("subject") String subject);

    @Query("SELECT o FROM OAuthIdentityEntity o WHERE o.userId = :userId ORDER BY o.linkedAt")
    List<OAuthIdentityEntity> findByUserId(@Param("userId") UUID userId);
}
