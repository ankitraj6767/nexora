package com.nexora.analytics.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import org.springframework.stereotype.Component;

import java.util.UUID;

/**
 * Derives {@code analytics_event.actor_key}.
 *
 * <h2>Why the analytics schema has no {@code user_id} column</h2>
 * Because a column that does not exist cannot be selected by accident. {@code RBAC_MATRIX.md} §5.2 says an
 * {@code ANALYST} sees aggregates and never individuals; if {@code analytics_event} held a {@code user_id},
 * that would be a policy enforced by remembering to write the right query, and every ad-hoc investigation
 * would be one {@code JOIN} away from a per-person behaviour log. Instead the table holds
 * {@code HMAC-SHA256(userId, analyticsSalt)} and nothing else, so joining analytics to identity requires
 * the salt — which analysts do not have.
 *
 * <h2>Keyed, not hashed</h2>
 * A plain {@code SHA-256(userId)} would be trivially reversible by anyone holding the table: the input
 * space is the set of user ids, which is enumerable from the identity database. Keying makes reversal
 * require the salt as well, which is the same argument as {@code identity_email.lookup_hash}
 * ({@code THREAT_MODEL.md} T-16).
 *
 * <h2>Why this is not rotatable</h2>
 * Stated here because the consequence is unusual. Rotating a cache key loses a cache; rotating this
 * <em>orphans data</em>. Every existing row keeps its old key, so:
 *
 * <ul>
 *   <li>retention deletion by actor — the only way to honour an erasure request against analytics —
 *       stops matching those rows, and they survive to the 13-month partition drop instead;</li>
 *   <li>any cohort or retention curve spanning the rotation splits one person into two actors, quietly
 *       inflating every distinct-actor count including DAU.</li>
 * </ul>
 *
 * <p>Both failures are silent and neither is recoverable, which is why the salt lives in
 * {@link NexoraProperties.Secrets} alongside the other keys that cannot be rotated, and why the Terraform
 * that generates it carries {@code ignore_changes}.
 */
@Component
public class ActorKeyDeriver {

    /**
     * The salt, revealed once at construction.
     *
     * <p>Following the convention of {@code AccountDirectoryService} and {@code OtpService}: a
     * {@code SecretString} is unwrapped in the constructor rather than at every call, so the number of
     * places that hold the plaintext is one and is visible here.
     */
    private final String salt;

    public ActorKeyDeriver(NexoraProperties properties) {
        this.salt = properties.secrets().analyticsSalt().reveal();
        if (salt == null || salt.isBlank()) {
            // A blank salt would produce a stable but unkeyed digest — reversible by anyone with the
            // table. Refused at startup rather than at first event, so a misconfigured deployment fails
            // where somebody is watching instead of silently writing reversible pseudonyms for a week.
            throw new IllegalStateException(
                    "nexora.secrets.analytics-salt is not set. It keys analytics_event.actor_key; "
                            + "without it the pseudonym is reversible from the user id. "
                            + "Generate one with: openssl rand -base64 48");
        }
    }

    /**
     * The pseudonymous key for an account.
     *
     * @param userId the account, never null — an anonymous event carries {@code anonymous_id} instead and
     *               must not be given a derived key, because there is nothing to derive it from
     */
    public byte[] deriveFor(UUID userId) {
        if (userId == null) {
            throw new IllegalArgumentException(
                    "No actor key for an anonymous event; leave actor_key null and set anonymous_id");
        }
        return Hashing.hmacSha256(salt, userId.toString());
    }
}
