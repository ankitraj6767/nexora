package com.nexora.analytics.infrastructure;

import com.nexora.analytics.domain.ActorKeyDeriver;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Erases an account's analytics events ({@code PRIVACY_MODEL.md} §6, step 6: "event rows for the actor key are
 * deleted").
 *
 * <h2>Every salt version, not just the active one</h2>
 * {@code analytics_event} has no user id, only {@code actor_key = HMAC(userId, salt)}. With a versioned salt
 * (V1051) a person's rows can be keyed under more than one version, and an erasure that derived only the active
 * key would delete their new rows and leave everything written before the rotation — the exact failure
 * {@code TODO.md} recorded. So the key is derived under every configured version, and the linkage is followed too:
 * a link row naming the active key points at an older key even when that older salt has since been removed from
 * configuration.
 *
 * <p>What remains unreachable is spelled out rather than implied: rows keyed under a salt that is no longer
 * configured <em>and</em> whose linkage has been dropped. RB-32 closes a window only after those partitions have
 * aged out or the old salt is kept for erasure, which is why this participant can say it removed everything.
 *
 * <p>Aggregates already computed ({@code analytics_daily_metric}, {@code analytics_cohort}) are not recomputed;
 * they hold no individual-level data.
 */
@Component
public class AnalyticsAccountErasure implements AccountErasure {

    private final ActorKeyDeriver deriver;
    private final AnalyticsEventStore events;
    private final ActorKeyLinkStore links;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;

    public AnalyticsAccountErasure(ActorKeyDeriver deriver, AnalyticsEventStore events, ActorKeyLinkStore links,
                                   org.springframework.jdbc.core.JdbcTemplate jdbc) {
        this.deriver = deriver;
        this.events = events;
        this.links = links;
        this.jdbc = jdbc;
    }

    @Override
    public String participantName() {
        return "analytics";
    }

    @Override
    public int order() {
        return ORDER_DERIVED;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of("analytics_event", "analytics_actor_key_link");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        List<AnalyticsEventStore.VersionedKey> keys = new ArrayList<>();
        for (ActorKeyDeriver.ActorKey key : deriver.allKeysFor(userId)) {
            keys.add(new AnalyticsEventStore.VersionedKey(key.version(), key.key()));
        }

        // Older keys reachable only through linkage: the salt that produced them may be gone from configuration,
        // but the link from the active key still names them. Added alongside, never instead of, a derived key for
        // the same version — a reconfigured salt under an old version number is a different key.
        byte[] active = deriver.derive(userId).key();
        List<Map<String, Object>> linked = jdbc.queryForList("""
                SELECT old_version, old_key FROM analytics_actor_key_link
                 WHERE new_version = ? AND new_key = ?
                """, (short) deriver.activeVersion(), active);
        for (Map<String, Object> row : linked) {
            keys.add(new AnalyticsEventStore.VersionedKey(
                    ((Number) row.get("old_version")).intValue(), (byte[]) row.get("old_key")));
        }

        int removed = events.deleteByActorKeys(keys);
        removed += links.deleteForKeys(keys.stream().map(AnalyticsEventStore.VersionedKey::key).toList());
        return Result.of(removed);
    }
}
