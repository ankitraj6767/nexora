package com.nexora.auth.domain;

import com.nexora.platform.config.NexoraProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

/**
 * Argon2id hashing, plus the two things a bare {@code PasswordEncoder} does not give us.
 *
 * <h2>1. Recorded cost parameters</h2>
 * The {@code m}/{@code t}/{@code p} used for a hash are stored alongside it. Cost targets rise with
 * hardware, and you cannot re-hash a password you do not hold the plaintext of — so the only opportunity
 * is the moment the user next types it. {@link #needsRehash} makes that a one-line check on the login
 * path instead of a migration that cannot actually be written.
 *
 * <h2>2. A dummy verification for unknown accounts</h2>
 * {@link #burnComparableTime()} performs a real Argon2 verification against a fixed hash when no account
 * matched. Without it, "no such account" returns in microseconds and "wrong password" takes ~100 ms, and
 * that difference is a reliable account-existence oracle — a completely uniform error body does nothing
 * to hide a 100× timing gap ({@code THREAT_MODEL.md} T-16).
 */
@Component
public class PasswordHasher {

    private static final Logger log = LoggerFactory.getLogger(PasswordHasher.class);

    /**
     * Verified against on the unknown-account path.
     *
     * <p>Computed once at startup from a random value nobody keeps, so the work is genuine and the
     * plaintext is unrecoverable.
     */
    private final String decoyHash;

    private final PasswordEncoder encoder;
    private final String currentParams;

    public PasswordHasher(PasswordEncoder encoder, NexoraProperties properties) {
        this.encoder = encoder;
        NexoraProperties.Password config = properties.password();
        this.currentParams = """
                {"m":%d,"t":%d,"p":%d}"""
                .formatted(config.memoryKib(), config.iterations(), config.parallelism());
        this.decoyHash = encoder.encode(
                com.nexora.platform.crypto.Hashing.randomToken(32));
        log.info("Password hasher ready with params {}", currentParams);
    }

    public String hash(String rawPassword) {
        return encoder.encode(rawPassword);
    }

    public boolean matches(String rawPassword, String storedHash) {
        return encoder.matches(rawPassword, storedHash);
    }

    /**
     * Spends roughly one verification's worth of CPU and discards the result.
     *
     * <p>Called on every path that would otherwise short-circuit before hashing: unknown account,
     * account with no credential row, account in a non-authenticable state.
     */
    public void burnComparableTime() {
        encoder.matches("nexora-timing-equaliser", decoyHash);
    }

    /** The parameter set new hashes are produced with, stored on the credential row. */
    public String currentParams() {
        return currentParams;
    }

    /** True when the stored hash predates the current cost target. */
    public boolean needsRehash(CredentialEntity credential) {
        return credential.needsRehash(currentParams);
    }
}
