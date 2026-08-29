package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.WebauthnCredentialEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface WebauthnCredentialRepository extends JpaRepository<WebauthnCredentialEntity, UUID> {

    List<WebauthnCredentialEntity> findByUserIdOrderByCreatedAtAsc(UUID userId);

    /**
     * Resolves a credential by the id the authenticator presented.
     *
     * <p>Globally unique, not scoped to a user: {@code credential_id} carries a UNIQUE constraint
     * because the authenticator generates it and two accounts cannot legitimately share one. Scoping
     * this to a user id would also make a discoverable-credential assertion impossible, since that flow
     * has no user until this lookup answers.
     */
    Optional<WebauthnCredentialEntity> findByCredentialId(byte[] credentialId);

    @Query("SELECT COUNT(c) FROM WebauthnCredentialEntity c WHERE c.userId = :userId")
    long countByUser(@Param("userId") UUID userId);

    /** Whether the account holds at least one key, which is what makes {@code webauthn} an offerable factor. */
    default boolean hasCredential(UUID userId) {
        return countByUser(userId) > 0;
    }

    void deleteByUserId(UUID userId);
}
