package com.nexora.analytics.domain;

import com.nexora.platform.config.SecretString;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;

/**
 * The versioned analytics salts {@link ActorKeyDeriver} keys {@code analytics_event.actor_key} with.
 *
 * <p>Bound beside {@code NexoraProperties.Secrets} on the same prefix rather than inside it, following
 * {@code SecretKeyringProperties}: the single {@code nexora.secrets.analytics-salt} stays required and is always
 * {@link #LEGACY_VERSION}, because it is the salt every row written before versioning was keyed with.
 *
 * <p>Supplied per environment as {@code NEXORA_SECRETS_ANALYTICSSALTS_0_VERSION} / {@code _0_SALT},
 * {@code _1_VERSION} / {@code _1_SALT} …, with {@code NEXORA_ANALYTICS_SALT_ACTIVE_VERSION} naming the one new events
 * are keyed under. Every configured version other than the active one is <em>in transition</em>: while it is listed,
 * {@link ActorKeyLinker} writes old→new linkage and erasure deletes rows keyed under it. Removing it from the list
 * closes the window ({@code RUNBOOKS.md} RB-32).
 *
 * @param analyticsSalts             additional salts, each {@code {version, salt}}. Empty is the single-salt
 *                                   deployment this replaced
 * @param analyticsSaltActiveVersion the version new events are keyed under; null means {@link #LEGACY_VERSION}
 */
@ConfigurationProperties(prefix = "nexora.secrets")
public record AnalyticsSaltProperties(List<Salt> analyticsSalts, Integer analyticsSaltActiveVersion) {

    /** The version of the single legacy {@code nexora.secrets.analytics-salt}. */
    public static final int LEGACY_VERSION = 1;

    public AnalyticsSaltProperties {
        analyticsSalts = analyticsSalts == null ? List.of() : List.copyOf(analyticsSalts);
        analyticsSaltActiveVersion = analyticsSaltActiveVersion == null
                ? LEGACY_VERSION : analyticsSaltActiveVersion;
    }

    /** The single-salt configuration: only the legacy salt, active. */
    public static AnalyticsSaltProperties legacyOnly() {
        return new AnalyticsSaltProperties(List.of(), LEGACY_VERSION);
    }

    /** One entry. {@code toString} never prints the salt, because {@link SecretString} does not. */
    public record Salt(int version, SecretString salt) {
    }
}
