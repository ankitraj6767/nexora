package com.nexora.analytics.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.crypto.Hashing;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;

/**
 * Derives {@code analytics_event.actor_key}, under a versioned salt.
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
 * <h2>Rotation, and why it needs more than a new salt</h2>
 * Rotating a cache key loses a cache; rotating this used to <em>orphan data</em>: every existing row kept its
 * old key, so erasure by actor stopped matching it and every cohort spanning the rotation split one person into
 * two actors. Versioning closes both:
 *
 * <ul>
 *   <li>new events are keyed under the {@linkplain #activeVersion() active version} and record it in
 *       {@code analytics_event.salt_version};</li>
 *   <li>while an older version is still configured, {@link ActorKeyLinker} writes
 *       {@code old key → new key} the first time an account is seen under the active version, and the rollups
 *       map old-version rows forward through that link — one person stays one actor;</li>
 *   <li>erasure derives the key under <em>every</em> configured version ({@link #allKeysFor}), so an erasure
 *       during the window still reaches rows written before it.</li>
 * </ul>
 *
 * The legacy single {@code nexora.secrets.analytics-salt} is always version 1. The procedure, including when the
 * old salt and its linkage can be dropped, is {@code RUNBOOKS.md} RB-32.
 */
@Component
@EnableConfigurationProperties(AnalyticsSaltProperties.class)
public class ActorKeyDeriver {

    /**
     * Every configured salt by version, revealed once at construction.
     *
     * <p>Following the convention of {@code AccountDirectoryService} and {@code OtpService}: a
     * {@code SecretString} is unwrapped in the constructor rather than at every call, so the number of
     * places that hold the plaintext is one and is visible here.
     */
    private final Map<Integer, String> salts;

    private final int activeVersion;

    /** The single-salt deployment: the legacy salt is version 1 and active. */
    public ActorKeyDeriver(NexoraProperties properties) {
        this(properties, AnalyticsSaltProperties.legacyOnly());
    }

    @Autowired
    public ActorKeyDeriver(NexoraProperties properties, AnalyticsSaltProperties versioned) {
        String legacy = properties.secrets().analyticsSalt() == null
                ? null : properties.secrets().analyticsSalt().reveal();
        if (legacy == null || legacy.isBlank()) {
            // A blank salt would produce a stable but unkeyed digest — reversible by anyone with the
            // table. Refused at startup rather than at first event, so a misconfigured deployment fails
            // where somebody is watching instead of silently writing reversible pseudonyms for a week.
            throw new IllegalStateException(
                    "nexora.secrets.analytics-salt is not set. It keys analytics_event.actor_key; "
                            + "without it the pseudonym is reversible from the user id. "
                            + "Generate one with: openssl rand -base64 48");
        }
        this.salts = Collections.unmodifiableMap(resolve(legacy, versioned));
        this.activeVersion = versioned.analyticsSaltActiveVersion();
        if (!salts.containsKey(activeVersion)) {
            throw new IllegalStateException(
                    "nexora.secrets.analytics-salt-active-version is " + activeVersion
                            + " but no salt with that version is configured. Configured: " + salts.keySet());
        }
    }

    private static Map<Integer, String> resolve(String legacy, AnalyticsSaltProperties versioned) {
        Map<Integer, String> resolved = new TreeMap<>();
        resolved.put(AnalyticsSaltProperties.LEGACY_VERSION, legacy);
        for (AnalyticsSaltProperties.Salt entry : versioned.analyticsSalts()) {
            if (entry.version() < 1 || entry.version() > Short.MAX_VALUE) {
                throw new IllegalStateException(
                        "nexora.secrets.analytics-salts: version " + entry.version()
                                + " is out of range (1.." + Short.MAX_VALUE + ")");
            }
            String salt = entry.salt() == null ? null : entry.salt().reveal();
            if (salt == null || salt.isBlank()) {
                throw new IllegalStateException(
                        "nexora.secrets.analytics-salts: version " + entry.version() + " has no salt");
            }
            String previous = resolved.putIfAbsent(entry.version(), salt);
            if (previous != null && !previous.equals(salt)) {
                // Version 1 listed with a salt that differs from the legacy one, or one version listed twice.
                // Either way two different salts would claim the same rows.
                throw new IllegalStateException(
                        "nexora.secrets.analytics-salts: version " + entry.version()
                                + " is configured with two different salts");
            }
        }
        if (resolved.values().stream().distinct().count() != resolved.size()) {
            // The same salt under two versions would make the "old" and "new" keys identical, and the linkage a
            // table of self-loops. Almost certainly a copy-paste in the secret store.
            throw new IllegalStateException(
                    "nexora.secrets.analytics-salts: two versions share one salt; each version needs its own");
        }
        return resolved;
    }

    /** The version new events are keyed under. */
    public int activeVersion() {
        return activeVersion;
    }

    /**
     * Configured versions other than the active one, oldest first.
     *
     * <p>Non-empty exactly during a transition window. Every one of these gets linkage written for it.
     */
    public List<Integer> transitionVersions() {
        List<Integer> versions = new ArrayList<>(salts.keySet());
        versions.remove(Integer.valueOf(activeVersion));
        return List.copyOf(versions);
    }

    /**
     * The pseudonymous key for an account under the active salt.
     *
     * @param userId the account, never null — an anonymous event carries {@code anonymous_id} instead and
     *               must not be given a derived key, because there is nothing to derive it from
     */
    public ActorKey derive(UUID userId) {
        return deriveUnder(activeVersion, userId);
    }

    /** {@link #derive}, bytes only. */
    public byte[] deriveFor(UUID userId) {
        return derive(userId).key();
    }

    /** The key for an account under one specific configured version. */
    public ActorKey deriveUnder(int version, UUID userId) {
        if (userId == null) {
            throw new IllegalArgumentException(
                    "No actor key for an anonymous event; leave actor_key null and set anonymous_id");
        }
        String salt = salts.get(version);
        if (salt == null) {
            throw new IllegalArgumentException("No analytics salt with version " + version + " is configured");
        }
        return new ActorKey(version, Hashing.hmacSha256(salt, userId.toString()));
    }

    /**
     * The key under every configured version. For erasure, which must reach rows written under a salt that is no
     * longer active but is still configured.
     */
    public List<ActorKey> allKeysFor(UUID userId) {
        List<ActorKey> keys = new ArrayList<>(salts.size());
        for (int version : salts.keySet()) {
            keys.add(deriveUnder(version, userId));
        }
        return List.copyOf(keys);
    }

    /**
     * A derived key and the salt version that produced it.
     *
     * <p>{@code toString} prints the version only: a key is a pseudonym, and logs are not where pseudonyms go.
     */
    public record ActorKey(int version, byte[] key) {

        @Override
        public String toString() {
            return "ActorKey[version=" + version + "]";
        }

        @Override
        public boolean equals(Object other) {
            return other instanceof ActorKey that && version == that.version
                    && java.util.Arrays.equals(key, that.key);
        }

        @Override
        public int hashCode() {
            return 31 * version + java.util.Arrays.hashCode(key);
        }
    }
}
