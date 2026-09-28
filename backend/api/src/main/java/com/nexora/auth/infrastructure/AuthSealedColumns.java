package com.nexora.auth.infrastructure;

import com.nexora.platform.crypto.SealedColumn;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * The columns {@code auth} seals with {@code SecretBox}, declared so a key rotation re-seals them (RB-31).
 *
 * <p>Today that is the TOTP seed and nothing else: passwords, recovery codes and tokens are hashed, not sealed.
 */
@Configuration(proxyBeanMethods = false)
public class AuthSealedColumns {

    @Bean
    SealedColumn totpSeedColumn() {
        return new SealedColumn("auth_mfa_totp", "user_id", "secret_encrypted");
    }
}
