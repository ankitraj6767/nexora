package com.nexora.feed.infrastructure;

import com.nexora.feed.domain.FeedExperimentRecorder;
import com.nexora.feed.domain.FeedExperimentService;
import com.nexora.feed.domain.GuardrailDecision;
import com.nexora.feed.domain.RankingVariant;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Date;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * {@code feed_experiment_daily} and {@code feed_experiment_guardrail}. JDBC: additive upserts and small aggregate
 * reads, no entity lifecycle. Neither table has a user or post column.
 */
@Repository
public class FeedExperimentStore {

    private final JdbcTemplate jdbc;

    public FeedExperimentStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    // ------------------------------------------------------------------ daily aggregates

    /** Adds deltas to their (day, variant) rows. Additive, so every instance flushes its own share. */
    public void add(List<FeedExperimentRecorder.Delta> deltas, Instant now) {
        if (deltas.isEmpty()) {
            return;
        }
        List<Object[]> rows = new ArrayList<>(deltas.size());
        for (FeedExperimentRecorder.Delta d : deltas) {
            rows.add(new Object[]{Date.valueOf(d.day()), d.variant().name(), d.pages(), d.items(), d.impressions(),
                    d.hidePost(), d.hideAuthor(), d.notInterested(), Timestamp.from(now)});
        }
        jdbc.batchUpdate("""
                INSERT INTO feed_experiment_daily
                    (day, variant, pages_served, items_served, impressions, hide_post, hide_author, not_interested,
                     updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (day, variant) DO UPDATE SET
                    pages_served   = feed_experiment_daily.pages_served   + EXCLUDED.pages_served,
                    items_served   = feed_experiment_daily.items_served   + EXCLUDED.items_served,
                    impressions    = feed_experiment_daily.impressions    + EXCLUDED.impressions,
                    hide_post      = feed_experiment_daily.hide_post      + EXCLUDED.hide_post,
                    hide_author    = feed_experiment_daily.hide_author    + EXCLUDED.hide_author,
                    not_interested = feed_experiment_daily.not_interested + EXCLUDED.not_interested,
                    updated_at     = EXCLUDED.updated_at
                """, rows);
    }

    /** Rows with {@code from <= day < until}, newest day first, CONTROL before TREATMENT. */
    public List<FeedExperimentService.DailyAggregate> daily(LocalDate from, LocalDate until) {
        return jdbc.query("""
                SELECT day, variant, pages_served, items_served, impressions, hide_post, hide_author, not_interested
                  FROM feed_experiment_daily
                 WHERE day >= ? AND day < ?
                 ORDER BY day DESC, variant
                """, FeedExperimentStore::daily, Date.valueOf(from), Date.valueOf(until));
    }

    public boolean hasDaysBefore(LocalDate day) {
        Boolean exists = jdbc.queryForObject(
                "SELECT EXISTS (SELECT 1 FROM feed_experiment_daily WHERE day < ?)", Boolean.class,
                Date.valueOf(day));
        return Boolean.TRUE.equals(exists);
    }

    /** Impressions and negative events per variant over {@code from <= day <= through}. Absent variants are empty. */
    public Map<RankingVariant, GuardrailDecision.Arm> totals(LocalDate from, LocalDate through) {
        Map<RankingVariant, GuardrailDecision.Arm> totals = new EnumMap<>(RankingVariant.class);
        jdbc.query("""
                SELECT variant,
                       COALESCE(SUM(impressions), 0) AS impressions,
                       COALESCE(SUM(hide_post + hide_author + not_interested), 0) AS negative
                  FROM feed_experiment_daily
                 WHERE day >= ? AND day <= ?
                 GROUP BY variant
                """, (ResultSet rs) -> {
                    RankingVariant variant = RankingVariant.valueOf(rs.getString("variant"));
                    totals.put(variant, new GuardrailDecision.Arm(rs.getLong("impressions"), rs.getLong("negative")));
                }, Date.valueOf(from), Date.valueOf(through));
        return totals;
    }

    // ------------------------------------------------------------------ guardrail state

    /** The guardrail row, creating it ARMED from {@code armedFrom} if absent, locked for the transaction. */
    public FeedExperimentService.GuardrailState lockGuardrail(String flagKey, LocalDate armedFrom) {
        jdbc.update("""
                INSERT INTO feed_experiment_guardrail (flag_key, state, armed_from)
                VALUES (?, 'ARMED', ?)
                ON CONFLICT (flag_key) DO NOTHING
                """, flagKey, Date.valueOf(armedFrom));
        return jdbc.queryForObject("SELECT * FROM feed_experiment_guardrail WHERE flag_key = ? FOR UPDATE",
                FeedExperimentStore::guardrail, flagKey);
    }

    public Optional<FeedExperimentService.GuardrailState> guardrail(String flagKey) {
        List<FeedExperimentService.GuardrailState> rows = jdbc.query(
                "SELECT * FROM feed_experiment_guardrail WHERE flag_key = ?", FeedExperimentStore::guardrail, flagKey);
        return rows.isEmpty() ? Optional.empty() : Optional.of(rows.getFirst());
    }

    /** Re-arms after an operator turned a tripped flag back on. Counts from {@code armedFrom} onward. */
    public void rearm(String flagKey, LocalDate armedFrom) {
        jdbc.update("""
                UPDATE feed_experiment_guardrail
                   SET state = 'ARMED', armed_from = ?, detail = 'Re-armed: the flag was turned back on.'
                 WHERE flag_key = ?
                """, Date.valueOf(armedFrom), flagKey);
    }

    /** Records that an evaluation found nothing to compare (flag off or missing), keeping the last comparison. */
    public void recordIdle(String flagKey, Instant at, String outcome) {
        jdbc.update("""
                UPDATE feed_experiment_guardrail SET last_evaluated_at = ?, last_outcome = ?
                 WHERE flag_key = ?
                """, Timestamp.from(at), outcome, flagKey);
    }

    /** Records one evaluation; {@code tripped} also moves the row to TRIPPED. */
    public void recordEvaluation(String flagKey, Instant at, String outcome, GuardrailDecision.Arm control,
                                 GuardrailDecision.Arm treatment, GuardrailDecision.Result result, boolean tripped) {
        jdbc.update("""
                UPDATE feed_experiment_guardrail
                   SET last_evaluated_at = ?, last_outcome = ?,
                       control_impressions = ?, control_negative = ?,
                       treatment_impressions = ?, treatment_negative = ?,
                       control_rate = ?, treatment_rate = ?, detail = ?,
                       state = CASE WHEN ? THEN 'TRIPPED' ELSE state END,
                       tripped_at = CASE WHEN ? THEN ? ELSE tripped_at END
                 WHERE flag_key = ?
                """,
                Timestamp.from(at), outcome,
                control.impressions(), control.negative(),
                treatment.impressions(), treatment.negative(),
                result == null ? null : result.controlRate(),
                result == null ? null : result.treatmentRate(),
                result == null ? null : truncate(result.detail()),
                tripped, tripped, Timestamp.from(at),
                flagKey);
    }

    // ------------------------------------------------------------------ mapping

    private static FeedExperimentService.DailyAggregate daily(ResultSet rs, int row) throws SQLException {
        return FeedExperimentService.DailyAggregate.of(
                rs.getDate("day").toLocalDate(),
                RankingVariant.valueOf(rs.getString("variant")),
                rs.getLong("pages_served"),
                rs.getLong("items_served"),
                rs.getLong("impressions"),
                rs.getLong("hide_post"),
                rs.getLong("hide_author"),
                rs.getLong("not_interested"));
    }

    private static FeedExperimentService.GuardrailState guardrail(ResultSet rs, int row) throws SQLException {
        Timestamp evaluated = rs.getTimestamp("last_evaluated_at");
        Timestamp tripped = rs.getTimestamp("tripped_at");
        return new FeedExperimentService.GuardrailState(
                rs.getString("flag_key"),
                rs.getString("state"),
                rs.getDate("armed_from").toLocalDate(),
                evaluated == null ? null : evaluated.toInstant(),
                rs.getString("last_outcome"),
                rs.getLong("control_impressions"),
                rs.getLong("control_negative"),
                rs.getLong("treatment_impressions"),
                rs.getLong("treatment_negative"),
                nullableDouble(rs, "control_rate"),
                nullableDouble(rs, "treatment_rate"),
                tripped == null ? null : tripped.toInstant(),
                rs.getString("detail"));
    }

    private static Double nullableDouble(ResultSet rs, String column) throws SQLException {
        double value = rs.getDouble(column);
        return rs.wasNull() ? null : value;
    }

    private static String truncate(String value) {
        return value == null || value.length() <= 500 ? value : value.substring(0, 500);
    }
}
