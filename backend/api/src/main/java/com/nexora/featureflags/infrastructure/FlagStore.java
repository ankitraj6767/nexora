package com.nexora.featureflags.infrastructure;

import com.nexora.featureflags.api.FlagDefinition;
import com.nexora.featureflags.api.FlagType;
import com.nexora.featureflags.api.RuleDimension;
import com.nexora.featureflags.api.RuleOperator;
import com.nexora.featureflags.api.TargetingRule;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ResultSetExtractor;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Array;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Reads and writes {@code featureflags_flag} and {@code featureflags_rule}.
 *
 * <h2>Why JdbcTemplate and not JPA</h2>
 * Deliberate, and it follows {@code MetaController}, which already reads
 * {@code featureflags_min_version} and {@code reactions_type} the same way.
 *
 * <p>These are small reference tables read as a whole set and written rarely by an operator. JPA would buy
 * nothing here — there is no object graph to navigate and no lazy loading to want — and it would cost
 * three entities that Hibernate validates against the live schema at boot, so a single column-name typo
 * becomes a process that will not start. {@code values text[]} is also a PostgreSQL array, which JPA maps
 * awkwardly and JDBC maps directly.
 *
 * <h2>One query for the whole set, not one per flag</h2>
 * {@link #loadAll()} reads every flag and every rule in two statements and assembles them in memory.
 * There are tens of flags, not thousands, and the alternative — a query per flag key on demand — is a
 * request that fans out into a dozen round trips on a page that renders a dozen gated components. The
 * whole set is then cached as one value.
 */
@Repository
public class FlagStore {

    private static final Logger log = LoggerFactory.getLogger(FlagStore.class);

    private final JdbcTemplate jdbc;
    private final Clock clock;

    public FlagStore(JdbcTemplate jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    /**
     * Every flag with its rules, keyed by flag key.
     *
     * <p>Rules arrive ordered by {@code sort_order}, which the evaluator relies on for its
     * first-match-wins semantics — so the ordering is the database's job and not something assembled
     * hopefully afterwards.
     *
     * <p>Both reads are {@link ResultSetExtractor}s, cast explicitly. A bare {@code (ResultSet rs) -> { while
     * (rs.next()) … }} lambda resolves to {@code RowCallbackHandler}, which JdbcTemplate calls once per row
     * <em>after</em> advancing — so the inner loop's first {@code next()} silently skipped the first flag and the
     * first rule of the whole set.
     */
    @Transactional(readOnly = true)
    public Map<String, FlagDefinition> loadAll() {
        Map<String, List<TargetingRule>> rulesByFlag = loadRules();

        Map<String, FlagDefinition> definitions = new LinkedHashMap<>();
        jdbc.query("""
                SELECT key, description, flag_type, enabled, rollout_percent, is_kill_switch
                  FROM featureflags_flag
                 ORDER BY key
                """, (ResultSetExtractor<Void>) (ResultSet rs) -> {
            while (rs.next()) {
                String key = rs.getString("key");
                Optional<FlagType> type = FlagType.parse(rs.getString("flag_type"));
                if (type.isEmpty()) {
                    // A flag_type the check constraint permits but this code does not know. Skipping
                    // rather than defaulting: an unknown type means an unknown lifecycle, and treating it
                    // as RELEASE could put it in a stale-flag report and get it deleted.
                    log.warn("Skipping flag {} with unrecognised flag_type {}",
                            key, rs.getString("flag_type"));
                    continue;
                }
                try {
                    definitions.put(key, new FlagDefinition(
                            key,
                            type.get(),
                            rs.getBoolean("enabled"),
                            rs.getInt("rollout_percent"),
                            rs.getBoolean("is_kill_switch"),
                            rulesByFlag.getOrDefault(key, List.of())));
                } catch (IllegalArgumentException e) {
                    // A row that violates an invariant the record enforces. Skipped, which means the flag
                    // reads as absent and therefore off — the fail-closed direction for a release flag.
                    log.warn("Skipping malformed flag {}: {}", key, e.getMessage());
                }
            }
            return null;
        });
        return definitions;
    }

    private Map<String, List<TargetingRule>> loadRules() {
        Map<String, List<TargetingRule>> byFlag = new LinkedHashMap<>();
        jdbc.query("""
                SELECT flag_key, dimension, operator, values, result, sort_order
                  FROM featureflags_rule
                 ORDER BY flag_key, sort_order
                """, (ResultSetExtractor<Void>) (ResultSet rs) -> {
            while (rs.next()) {
                String flagKey = rs.getString("flag_key");
                Optional<RuleDimension> dimension = RuleDimension.parse(rs.getString("dimension"));
                Optional<RuleOperator> operator = RuleOperator.parse(rs.getString("operator"));
                if (dimension.isEmpty() || operator.isEmpty()) {
                    log.warn("Skipping rule on {} with unrecognised dimension/operator {}/{}",
                            flagKey, rs.getString("dimension"), rs.getString("operator"));
                    continue;
                }
                List<String> values = readTextArray(rs, "values");
                try {
                    byFlag.computeIfAbsent(flagKey, k -> new ArrayList<>())
                            .add(new TargetingRule(dimension.get(), operator.get(), values,
                                    rs.getBoolean("result"), rs.getInt("sort_order")));
                } catch (IllegalArgumentException e) {
                    // A single malformed rule is dropped rather than failing the whole flag. Logged at
                    // warn because a dropped deny rule is a rule that has stopped protecting somebody,
                    // which somebody needs to see.
                    log.warn("Skipping malformed rule on {}: {}", flagKey, e.getMessage());
                }
            }
            return null;
        });
        return byFlag;
    }

    private static List<String> readTextArray(ResultSet rs, String column) throws SQLException {
        Array array = rs.getArray(column);
        if (array == null) {
            return List.of();
        }
        Object raw = array.getArray();
        if (!(raw instanceof Object[] elements)) {
            return List.of();
        }
        List<String> values = new ArrayList<>(elements.length);
        for (Object element : elements) {
            if (element != null) {
                values.add(String.valueOf(element));
            }
        }
        return values;
    }

    /**
     * Sets a flag's master switch and rollout percentage.
     *
     * <p>{@code fully_rolled_out_at} is maintained here rather than by a trigger, because it is a product
     * fact ("this reached everybody, start counting down to deletion") rather than a row-touch. Set when a
     * flag first reaches 100 and enabled; cleared if it is pulled back, so the stale-flag clock restarts
     * rather than reporting a flag that is no longer fully rolled out.
     *
     * @return true when a row was updated, false when the key does not exist
     */
    @Transactional
    public boolean updateRollout(String flagKey, boolean enabled, int rolloutPercent, UUID actorId) {
        if (rolloutPercent < 0 || rolloutPercent > 100) {
            throw new IllegalArgumentException("rolloutPercent must be 0..100");
        }
        int updated = jdbc.update("""
                UPDATE featureflags_flag
                   SET enabled = ?,
                       rollout_percent = ?,
                       updated_by = ?,
                       fully_rolled_out_at = CASE
                           WHEN ? AND ? >= 100 THEN COALESCE(fully_rolled_out_at, ?)
                           ELSE NULL
                       END
                 WHERE key = ?
                """,
                enabled,
                rolloutPercent,
                actorId,
                enabled,
                rolloutPercent,
                java.sql.Timestamp.from(clock.instant()),
                flagKey);
        return updated > 0;
    }

    /**
     * Replaces a flag's whole rule list, in order, in one transaction.
     *
     * <p>Replace rather than patch, because the list is ordered and first-match-wins: inserting one rule changes the
     * meaning of every rule after it, so the unit an operator reviews and saves is the list. The flag row is locked
     * first, so two operators saving at once serialise and the second's list wins whole rather than interleaving.
     *
     * <p>{@code fully_rolled_out_at} follows {@link FlagDefinition#isFullyRolledOut()}, which requires no rules: adding
     * a rule to a 100% flag stops its stale-flag clock, and removing the last one starts it.
     *
     * @return false when the flag does not exist
     */
    @Transactional
    public boolean replaceRules(String flagKey, List<TargetingRule> rules, UUID actorId) {
        List<Boolean> locked = jdbc.query("SELECT true FROM featureflags_flag WHERE key = ? FOR UPDATE",
                (rs, i) -> Boolean.TRUE, flagKey);
        if (locked.isEmpty()) {
            return false;
        }
        jdbc.update("DELETE FROM featureflags_rule WHERE flag_key = ?", flagKey);
        for (TargetingRule rule : rules) {
            jdbc.update(connection -> {
                var ps = connection.prepareStatement("""
                        INSERT INTO featureflags_rule (id, flag_key, dimension, operator, values, result, sort_order)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """);
                ps.setObject(1, com.nexora.platform.id.Uuid7.generate());
                ps.setString(2, flagKey);
                ps.setString(3, rule.dimension().name());
                ps.setString(4, rule.operator().name());
                ps.setArray(5, connection.createArrayOf("text", rule.values().toArray()));
                ps.setBoolean(6, rule.result());
                ps.setShort(7, (short) rule.sortOrder());
                return ps;
            });
        }
        jdbc.update("""
                UPDATE featureflags_flag
                   SET updated_by = ?,
                       fully_rolled_out_at = CASE
                           WHEN enabled AND rollout_percent >= 100 AND ? THEN COALESCE(fully_rolled_out_at, ?)
                           ELSE NULL
                       END
                 WHERE key = ?
                """, actorId, rules.isEmpty(), java.sql.Timestamp.from(clock.instant()), flagKey);
        return true;
    }

    /** Flags that reached 100% and are eligible for deletion. Kill switches are excluded by type. */
    @Transactional(readOnly = true)
    public List<com.nexora.featureflags.api.StaleFlag> findStale(java.time.Duration olderThan) {
        java.sql.Timestamp cutoff = java.sql.Timestamp.from(clock.instant().minus(olderThan));
        return jdbc.query("""
                SELECT key, description, fully_rolled_out_at
                  FROM featureflags_flag
                 WHERE flag_type IN ('RELEASE', 'EXPERIMENT')
                   AND fully_rolled_out_at IS NOT NULL
                   AND fully_rolled_out_at < ?
                 ORDER BY fully_rolled_out_at
                """,
                (rs, rowNum) -> new com.nexora.featureflags.api.StaleFlag(
                        rs.getString("key"),
                        rs.getString("description"),
                        rs.getTimestamp("fully_rolled_out_at").toInstant().toString()),
                cutoff);
    }
}
