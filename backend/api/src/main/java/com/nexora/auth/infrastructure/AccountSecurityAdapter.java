package com.nexora.auth.infrastructure;

import com.nexora.auth.domain.CredentialEntity;
import com.nexora.auth.domain.PasswordHasher;
import com.nexora.auth.domain.TokenIssuer;
import com.nexora.users.api.AccountSecurity;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.Optional;
import java.util.UUID;

/**
 * {@code auth}'s implementation of {@link AccountSecurity}.
 *
 * <p>An adapter rather than a method on an existing service, so that the only thing crossing the module boundary
 * is the two operations {@code users} actually needs. {@code CredentialRepository} and {@code TokenIssuer} stay
 * inside {@code auth} where they belong.
 */
@Service
public class AccountSecurityAdapter implements AccountSecurity {

    private static final Logger log = LoggerFactory.getLogger(AccountSecurityAdapter.class);

    private final CredentialRepository credentials;
    private final PasswordHasher passwordHasher;
    private final TokenIssuer tokenIssuer;

    public AccountSecurityAdapter(CredentialRepository credentials,
                                  PasswordHasher passwordHasher,
                                  TokenIssuer tokenIssuer) {
        this.credentials = credentials;
        this.passwordHasher = passwordHasher;
        this.tokenIssuer = tokenIssuer;
    }

    @Override
    @Transactional(readOnly = true)
    public boolean confirmsPassword(UUID userId, String password) {
        if (password == null || password.isEmpty()) {
            return false;
        }
        Optional<CredentialEntity> credential = credentials.findById(userId);
        if (credential.isEmpty()) {
            // No password to confirm. False rather than true — see AccountSecurity#confirmsPassword. The
            // Argon2 verify is skipped, which is a timing difference, but the caller already knows which
            // account it is asking about so there is nothing here to learn.
            log.info("Password confirmation refused for {}: no password credential", userId);
            return false;
        }
        boolean matches = passwordHasher.matches(password, credential.get().getPasswordHash());
        if (!matches) {
            log.info("Password confirmation failed for {}", userId);
        }
        return matches;
    }

    @Override
    @Transactional
    public int revokeAllSessions(UUID userId, String reason) {
        // Null for the "except" argument: every session goes, including the caller's. See the port.
        return tokenIssuer.revokeAllSessions(userId, null, reason);
    }
}
