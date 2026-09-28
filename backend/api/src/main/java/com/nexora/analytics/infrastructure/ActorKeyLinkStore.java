package com.nexora.analytics.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;

/**
 * Reads and writes {@code analytics_actor_key_link} (V1051).
 *
 * <p>Both key columns are one-way HMACs of the same account under two salt versions; nothing here takes or returns
 * a user id. See {@code ActorKeyLinker} for when a link is written and {@code AnalyticsMetricStore} for how the
 * rollups read it.
 */
@Repository
public class ActorKeyLinkStore {

    private final JdbcTemplate jdbc;

    public ActorKeyLinkStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Records {@code old → new}. Idempotent: a second call for the same pair is a no-op.
     *
     * @return true when the row was new
     */
    @Transactional
    public boolean link(int oldVersion, byte[] oldKey, int newVersion, byte[] newKey) {
        return jdbc.update("""
                        INSERT INTO analytics_actor_key_link (old_version, old_key, new_version, new_key)
                        VALUES (?, ?, ?, ?)
                        ON CONFLICT (old_version, old_key, new_version) DO NOTHING
                        """,
                (short) oldVersion, oldKey, (short) newVersion, newKey) > 0;
    }

    /**
     * Removes every link that ends at or starts from one of these keys. The erasure path.
     *
     * @return rows removed
     */
    @Transactional
    public int deleteForKeys(List<byte[]> keys) {
        int removed = 0;
        for (byte[] key : keys) {
            removed += jdbc.update(
                    "DELETE FROM analytics_actor_key_link WHERE new_key = ? OR old_key = ?", key, key);
        }
        return removed;
    }

    /**
     * Drops the linkage out of one retired version — the last step of closing a transition window (RB-32).
     *
     * @return rows removed
     */
    @Transactional
    public int dropLinksFrom(int oldVersion) {
        return jdbc.update("DELETE FROM analytics_actor_key_link WHERE old_version = ?", (short) oldVersion);
    }

    /** How many links exist out of a version. For the runbook's "is the window still doing anything" check. */
    @Transactional(readOnly = true)
    public long countLinksFrom(int oldVersion) {
        Long count = jdbc.queryForObject(
                "SELECT count(*) FROM analytics_actor_key_link WHERE old_version = ?",
                Long.class, (short) oldVersion);
        return count == null ? 0 : count;
    }
}
