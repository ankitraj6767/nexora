package com.nexora.notifications.infrastructure;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** Internal startup-only schema proof. Enable writes only after every notification writer is compatible. */
@Component
@DependsOnDatabaseInitialization
public class NotificationGroupLedgerSupport {
    private static final Logger log = LoggerFactory.getLogger(NotificationGroupLedgerSupport.class);
    private final boolean schemaReady;
    private final boolean writesEnabled;

    public NotificationGroupLedgerSupport(@Value("${NEXORA_NOTIFICATION_GROUP_LEDGER_ENABLED:false}") boolean optedIn,
                                          JdbcTemplate jdbc) {
        schemaReady = verifySchema(jdbc);
        writesEnabled = optedIn && schemaReady;
        if (writesEnabled) log.info("Notification group actor ledger writes enabled after verified schema");
    }

    public boolean schemaReady() { return schemaReady; }
    public boolean writesEnabled() { return writesEnabled; }

    private static boolean verifySchema(JdbcTemplate jdbc) {
        try {
            boolean ready = Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
                                    WHERE a.attrelid=pg_catalog.to_regclass('notifications_group')
                                      AND a.attname='actor_ledger_complete' AND a.attnotnull AND NOT a.attisdropped)
                       AND (SELECT count(*) FROM pg_catalog.pg_attribute a
                             WHERE a.attrelid=pg_catalog.to_regclass('notifications_group_actor')
                               AND a.attname IN ('group_id','actor_id','occurred_at')
                               AND a.attnotnull AND NOT a.attisdropped)=3
                       AND EXISTS (SELECT 1 FROM pg_catalog.pg_index i
                                    WHERE i.indrelid=pg_catalog.to_regclass('notifications_group_actor')
                                      AND i.indisprimary AND i.indisvalid AND i.indisready AND i.indnkeyatts=2
                                      AND pg_catalog.pg_get_indexdef(i.indexrelid,1,true)='group_id'
                                      AND pg_catalog.pg_get_indexdef(i.indexrelid,2,true)='actor_id')
                       AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
                                    WHERE c.conrelid=pg_catalog.to_regclass('notifications_group_actor')
                                      AND c.confrelid=pg_catalog.to_regclass('notifications_group')
                                      AND c.contype='f' AND c.confdeltype='c' AND c.convalidated)
                       AND (SELECT count(*) FROM pg_catalog.pg_index i
                             WHERE i.indisvalid AND i.indisready AND i.indexrelid IN (
                                pg_catalog.to_regclass('notifications_group_actor_by_actor_idx'),
                                pg_catalog.to_regclass('notifications_group_actor_recent_idx'),
                                pg_catalog.to_regclass('notifications_group_first_at_idx'),
                                pg_catalog.to_regclass('notifications_group_legacy_sample_idx')))=4
                    """, Boolean.class));
            if (!ready) log.warn("Notification group ledger unavailable: schema not verified");
            return ready;
        } catch (DataAccessException unavailable) {
            log.warn("Notification group ledger unavailable: schema check failed");
            return false;
        }
    }
}
