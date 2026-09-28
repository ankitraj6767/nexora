package com.nexora.socialgraph.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.UUID;

/**
 * The denormalised follower / following / friend counters in {@code socialgraph_counter}.
 *
 * <h2>Written in the edge's own transaction</h2>
 * Every method here is called from inside the transaction that creates or destroys the edge, and only after the
 * edge write is known to have changed something (a flushed insert, a delete that returned a row count, a
 * conditional update that matched). That is what makes the counters exact rather than eventually consistent:
 * the edge and its count commit or roll back together, so a disagreement found by
 * {@code GraphCounterReconciliationWorker} means something broke, never that something lagged.
 *
 * <h2>Upsert with a clamp</h2>
 * One {@code INSERT … ON CONFLICT DO UPDATE}, so a missing row is created rather than silently skipped, and
 * {@code GREATEST(0, …)} so a decrement against a row that is already wrong cannot trip the table's
 * non-negative CHECK — which would otherwise make the <em>unfollow</em> fail and leave the user unable to undo
 * their own action until somebody repaired the row. The clamp keeps the control usable and leaves the drift
 * visible to reconciliation, the same choice the reaction counters made.
 *
 * <h2>Lock order</h2>
 * An edge moves two rows. Both are written by one statement whose input is sorted by {@code user_id} in SQL, so
 * two concurrent edges between the same pair (A follows B while B follows A) lock the two counter rows in the
 * same order and cannot deadlock.
 *
 * <p>JDBC rather than JPA for the same reason as {@code NotificationGroupStore}: an atomic increment has no JPA
 * form that is not read-modify-write.
 */
@Component
public class GraphCounterStore {

    private final JdbcTemplate jdbc;

    public GraphCounterStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** An active follow edge appeared: the followee gains a follower, the follower a followee. */
    public void followActivated(UUID followerId, UUID followeeId) {
        adjustPair(followeeId, 1, 0, 0, followerId, 0, 1, 0);
    }

    /** An active follow edge went away. Never call this for a pending edge — it was never counted. */
    public void followDeactivated(UUID followerId, UUID followeeId) {
        adjustPair(followeeId, -1, 0, 0, followerId, 0, -1, 0);
    }

    public void friendshipFormed(UUID one, UUID other) {
        adjustPair(one, 0, 0, 1, other, 0, 0, 1);
    }

    public void friendshipEnded(UUID one, UUID other) {
        adjustPair(one, 0, 0, -1, other, 0, 0, -1);
    }

    /** The stored counters, or zeros when the account has never had an edge. */
    public Counters read(UUID userId) {
        List<Counters> rows = jdbc.query("""
                        SELECT follower_count, following_count, friend_count
                          FROM socialgraph_counter WHERE user_id = ?
                        """,
                (rs, n) -> new Counters(rs.getInt(1), rs.getInt(2), rs.getInt(3)), userId);
        return rows.isEmpty() ? Counters.ZERO : rows.get(0);
    }

    /**
     * Deletes every follow edge touching {@code userId} and decrements the counterparties, in one statement.
     *
     * <p>One statement is the point. The erasure saga may be retried, and a decrement computed separately from the
     * delete would run again on a retry that found nothing left to delete — walking every counterparty's count
     * down once per attempt. Here the decrement is derived from the rows the {@code DELETE … RETURNING} actually
     * removed, so a second run removes nothing and decrements nothing. The erased account's own row is dropped
     * by the caller.
     *
     * @return the follow rows deleted
     */
    public int eraseFollowEdges(UUID userId) {
        Integer removed = jdbc.queryForObject("""
                WITH gone AS (
                    DELETE FROM socialgraph_follow
                     WHERE follower_id = ?::uuid OR followee_id = ?::uuid
                    RETURNING follower_id, followee_id, state
                ), deltas AS (
                    SELECT uid, sum(lost_follower) AS lost_follower, sum(lost_following) AS lost_following
                      FROM (SELECT followee_id AS uid, 1 AS lost_follower, 0 AS lost_following
                              FROM gone WHERE state = 'ACTIVE' AND follower_id = ?::uuid
                            UNION ALL
                            SELECT follower_id, 0, 1
                              FROM gone WHERE state = 'ACTIVE' AND followee_id = ?::uuid) t
                     GROUP BY uid
                ), adjusted AS (
                    UPDATE socialgraph_counter c
                       SET follower_count  = GREATEST(0, c.follower_count - d.lost_follower),
                           following_count = GREATEST(0, c.following_count - d.lost_following),
                           updated_at = now()
                      FROM deltas d
                     WHERE c.user_id = d.uid AND d.uid <> ?::uuid
                    RETURNING c.user_id
                )
                SELECT count(*)::int FROM gone
                """, Integer.class, userId, userId, userId, userId, userId);
        return removed == null ? 0 : removed;
    }

    /** As {@link #eraseFollowEdges}, for friendships. */
    public int eraseFriendships(UUID userId) {
        Integer removed = jdbc.queryForObject("""
                WITH gone AS (
                    DELETE FROM socialgraph_friendship
                     WHERE user_a_id = ?::uuid OR user_b_id = ?::uuid
                    RETURNING CASE WHEN user_a_id = ?::uuid THEN user_b_id ELSE user_a_id END AS other_id
                ), adjusted AS (
                    UPDATE socialgraph_counter c
                       SET friend_count = GREATEST(0, c.friend_count - d.lost), updated_at = now()
                      FROM (SELECT other_id, count(*) AS lost FROM gone GROUP BY other_id) d
                     WHERE c.user_id = d.other_id
                    RETURNING c.user_id
                )
                SELECT count(*)::int FROM gone
                """, Integer.class, userId, userId, userId);
        return removed == null ? 0 : removed;
    }

    /**
     * Applies two deltas of one sign.
     *
     * <p>Increments are one upsert whose input is sorted by user id, so the two rows are locked in a fixed order.
     * Decrements cannot use the same statement: {@code EXCLUDED} carries the proposed row, whose value has to
     * satisfy the non-negative CHECK before conflict resolution runs, so a negative delta cannot travel through
     * it. They lock both rows in user-id order first and then update — same order, so a decrement and an
     * increment on the same pair cannot deadlock either. A missing row needs no decrement: it already reads as
     * zero, and the edge that should have counted is reconciliation's business.
     */
    private void adjustPair(UUID a, int aFollowers, int aFollowing, int aFriends,
                            UUID b, int bFollowers, int bFollowing, int bFriends) {
        boolean increment = aFollowers + aFollowing + aFriends + bFollowers + bFollowing + bFriends > 0;
        if (increment) {
            jdbc.update("""
                    INSERT INTO socialgraph_counter
                        (user_id, follower_count, following_count, friend_count, updated_at)
                    SELECT v.user_id, v.fr, v.fg, v.fd, now()
                      FROM (VALUES (?::uuid, ?::int, ?::int, ?::int),
                                   (?::uuid, ?::int, ?::int, ?::int)) AS v(user_id, fr, fg, fd)
                     ORDER BY v.user_id
                    ON CONFLICT (user_id) DO UPDATE SET
                        follower_count  = socialgraph_counter.follower_count + EXCLUDED.follower_count,
                        following_count = socialgraph_counter.following_count + EXCLUDED.following_count,
                        friend_count    = socialgraph_counter.friend_count + EXCLUDED.friend_count,
                        updated_at      = now()
                    """, a, aFollowers, aFollowing, aFriends, b, bFollowers, bFollowing, bFriends);
            return;
        }
        jdbc.query("""
                SELECT user_id FROM socialgraph_counter
                 WHERE user_id IN (?::uuid, ?::uuid)
                 ORDER BY user_id
                   FOR UPDATE
                """, (rs, n) -> null, a, b);
        jdbc.update("""
                UPDATE socialgraph_counter c
                   SET follower_count  = GREATEST(0, c.follower_count + v.fr),
                       following_count = GREATEST(0, c.following_count + v.fg),
                       friend_count    = GREATEST(0, c.friend_count + v.fd),
                       updated_at      = now()
                  FROM (VALUES (?::uuid, ?::int, ?::int, ?::int),
                               (?::uuid, ?::int, ?::int, ?::int)) AS v(user_id, fr, fg, fd)
                 WHERE c.user_id = v.user_id
                """, a, aFollowers, aFollowing, aFriends, b, bFollowers, bFollowing, bFriends);
    }

    // ------------------------------------------------------------------ reconciliation

    private static final UUID LOWEST = new UUID(0L, 0L);

    /**
     * The next slice of accounts after {@code after}, with their stored counters and the counts the edges imply.
     *
     * <p>Driven from the edges <em>and</em> the counter table (the union of both, keyset by user id), so an account
     * whose counter row is missing entirely is found rather than skipped — scanning the counter table alone would be
     * blind to exactly that drift. Each comparison is one statement, so the stored value and the recount read the
     * same snapshot: a counter and its edge commit together, and an edge change landing mid-pass cannot produce a
     * false finding.
     *
     * @param after exclusive cursor; null starts from the lowest id
     */
    public List<Check> slice(UUID after, int limit) {
        UUID from = after == null ? LOWEST : after;
        return jdbc.query("""
                WITH ids AS (
                    SELECT id FROM (
                        (SELECT user_id AS id FROM socialgraph_counter
                          WHERE user_id > ?::uuid ORDER BY user_id LIMIT ?)
                        UNION
                        (SELECT DISTINCT followee_id FROM socialgraph_follow
                          WHERE state = 'ACTIVE' AND followee_id > ?::uuid ORDER BY 1 LIMIT ?)
                        UNION
                        (SELECT DISTINCT follower_id FROM socialgraph_follow
                          WHERE state = 'ACTIVE' AND follower_id > ?::uuid ORDER BY 1 LIMIT ?)
                        UNION
                        (SELECT DISTINCT user_a_id FROM socialgraph_friendship
                          WHERE user_a_id > ?::uuid ORDER BY 1 LIMIT ?)
                        UNION
                        (SELECT DISTINCT user_b_id FROM socialgraph_friendship
                          WHERE user_b_id > ?::uuid ORDER BY 1 LIMIT ?)
                    ) candidates
                    ORDER BY id
                    LIMIT ?
                )
                SELECT ids.id,
                       c.user_id IS NOT NULL AS has_row,
                       COALESCE(c.follower_count, 0)  AS stored_followers,
                       COALESCE(c.following_count, 0) AS stored_following,
                       COALESCE(c.friend_count, 0)    AS stored_friends,
                       (SELECT count(*) FROM socialgraph_follow f
                         WHERE f.followee_id = ids.id AND f.state = 'ACTIVE') AS actual_followers,
                       (SELECT count(*) FROM socialgraph_follow f
                         WHERE f.follower_id = ids.id AND f.state = 'ACTIVE') AS actual_following,
                       (SELECT count(*) FROM socialgraph_friendship s
                         WHERE s.user_a_id = ids.id OR s.user_b_id = ids.id) AS actual_friends
                  FROM ids
                  LEFT JOIN socialgraph_counter c ON c.user_id = ids.id
                 ORDER BY ids.id
                """,
                (rs, n) -> new Check(
                        rs.getObject("id", UUID.class),
                        rs.getBoolean("has_row"),
                        new Counters(rs.getInt("stored_followers"), rs.getInt("stored_following"),
                                rs.getInt("stored_friends")),
                        new Counters(rs.getInt("actual_followers"), rs.getInt("actual_following"),
                                rs.getInt("actual_friends"))),
                from, limit, from, limit, from, limit, from, limit, from, limit, limit);
    }

    /**
     * Records a finding in {@code socialgraph_counter_drift}, unless the same open finding is already there — a
     * drift that persists across passes is one finding, not one per hour.
     *
     * @return whether a new row was written
     */
    public boolean recordDrift(UUID findingId, UUID userId, String counterName, int stored, int actual) {
        return jdbc.update("""
                INSERT INTO socialgraph_counter_drift (id, user_id, counter_name, stored_value, actual_value)
                SELECT ?::uuid, ?::uuid, ?, ?, ?
                 WHERE NOT EXISTS (SELECT 1 FROM socialgraph_counter_drift d
                                    WHERE d.user_id = ?::uuid AND d.counter_name = ?
                                      AND d.corrected_at IS NULL
                                      AND d.stored_value = ? AND d.actual_value = ?)
                """, findingId, userId, counterName, stored, actual,
                userId, counterName, stored, actual) > 0;
    }

    /**
     * Recomputes one account's counters from its edges and closes its open findings.
     *
     * <p>Only reached with {@code nexora.socialgraph.counter-reconciliation.repair=true}, and only for an account
     * the same pass has just reported. Locks the row first so a concurrent edge change waits rather than being
     * overwritten by a recount taken before it committed.
     */
    public void repair(UUID userId) {
        jdbc.query("SELECT user_id FROM socialgraph_counter WHERE user_id = ?::uuid FOR UPDATE",
                (rs, n) -> null, userId);
        jdbc.update("""
                INSERT INTO socialgraph_counter (user_id, follower_count, following_count, friend_count, updated_at)
                SELECT ?::uuid,
                       (SELECT count(*) FROM socialgraph_follow WHERE followee_id = ?::uuid AND state = 'ACTIVE'),
                       (SELECT count(*) FROM socialgraph_follow WHERE follower_id = ?::uuid AND state = 'ACTIVE'),
                       (SELECT count(*) FROM socialgraph_friendship WHERE user_a_id = ?::uuid OR user_b_id = ?::uuid),
                       now()
                ON CONFLICT (user_id) DO UPDATE SET
                    follower_count  = EXCLUDED.follower_count,
                    following_count = EXCLUDED.following_count,
                    friend_count    = EXCLUDED.friend_count,
                    updated_at      = now()
                """, userId, userId, userId, userId, userId);
        jdbc.update("""
                UPDATE socialgraph_counter_drift SET corrected_at = now()
                 WHERE user_id = ?::uuid AND corrected_at IS NULL
                """, userId);
    }

    /**
     * @param followers accounts actively following this one
     * @param following accounts this one actively follows
     * @param friends   friendships
     */
    public record Counters(int followers, int following, int friends) {
        public static final Counters ZERO = new Counters(0, 0, 0);
    }

    /** One account's stored counters against the recount. {@code hasRow} false means the row is missing. */
    public record Check(UUID userId, boolean hasRow, Counters stored, Counters actual) {
        public boolean drifted() {
            return !stored.equals(actual);
        }
    }
}
