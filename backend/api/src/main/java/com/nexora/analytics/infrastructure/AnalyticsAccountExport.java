package com.nexora.analytics.infrastructure;

import com.nexora.analytics.api.AnalyticsEventName;
import com.nexora.analytics.domain.ActorKeyDeriver;
import com.nexora.platform.account.AccountExport;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;

/** A summary of telemetry categories retained for the subject, never individual analytics event records. */
@Component
public class AnalyticsAccountExport implements AccountExport {

    private final ActorKeyDeriver deriver;
    private final JdbcTemplate jdbc;

    public AnalyticsAccountExport(ActorKeyDeriver deriver, JdbcTemplate jdbc) {
        this.deriver = deriver;
        this.jdbc = jdbc;
    }

    @Override
    public String participantName() {
        return "analytics";
    }

    @Override
    public int order() {
        return ORDER_HISTORY;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of("analytics_event", List.of("name"));
    }

    @Override
    public void export(UUID userId, Sink sink) {
        // Match the reachability policy of AnalyticsAccountErasure: every configured version and
        // older keys linked directly to the active key. The pair includes the version.
        Set<ActorKeyDeriver.ActorKey> keys = new HashSet<>(deriver.allKeysFor(userId));
        ActorKeyDeriver.ActorKey active = deriver.derive(userId);
        jdbc.query("""
                SELECT old_version, old_key FROM analytics_actor_key_link
                WHERE new_version = ? AND new_key = ?
                """, rs -> {
            keys.add(new ActorKeyDeriver.ActorKey(rs.getInt("old_version"), rs.getBytes("old_key")));
        }, (short) active.version(), active.key());

        Set<String> categories = new TreeSet<>();
        for (ActorKeyDeriver.ActorKey key : keys) {
            List<String> retained = jdbc.queryForList("""
                    SELECT DISTINCT name FROM analytics_event
                    WHERE salt_version = ? AND actor_key = ?
                    """, String.class, (short) key.version(), key.key());
            retained.stream()
                    .filter(name -> AnalyticsEventName.fromWireName(name).isPresent())
                    .forEach(categories::add);
        }

        Dataset summary = sink.dataset("analytics_summary", "Your retained analytics categories",
                "Registered categories of telemetry retained and attributable to your account, "
                        + "not individual events or a record of behaviour over time.");
        categories.forEach(name -> summary.row(Map.of("name", name)));
        sink.omit("Individual analytics events, actor keys, context, properties and device or session identifiers",
                "Only the registered telemetry categories are included; raw events and linkage material are excluded.");
        sink.omit("Anonymous, expired, unlinked or unregistered telemetry",
                "This summary covers retained registered categories attributable to your account through configured "
                        + "salt versions or retained links to the active key. It cannot reconstruct expired data "
                        + "or identify anonymous or no-longer-linked events.");
    }
}
