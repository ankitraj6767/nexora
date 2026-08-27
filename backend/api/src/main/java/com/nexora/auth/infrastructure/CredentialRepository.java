package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.CredentialEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.UUID;

@Repository
public interface CredentialRepository extends JpaRepository<CredentialEntity, UUID> {

    boolean existsByUserId(UUID userId);
}
