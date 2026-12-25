package com.nexora.meta;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Startup-only assurance for the keyed send protocol. The switch stays off until the operator has upgraded
 * every API/realtime instance and completed V1085. A mixed-version rolling deployment is not safe for retries,
 * even if the instance answering metadata happens to be new.
 */
@Component
@DependsOnDatabaseInitialization
public class KeyedMessageReplayCapability {
    private static final Logger log = LoggerFactory.getLogger(KeyedMessageReplayCapability.class);
    private final boolean available;

    public KeyedMessageReplayCapability(@Value("${NEXORA_KEYED_MESSAGE_REPLAY_ENABLED:false}") boolean optedIn,
                                        JdbcTemplate jdbc) {
        available = optedIn && schemaReady(jdbc);
    }

    public boolean available() {
        return available;
    }

    private static boolean schemaReady(JdbcTemplate jdbc) {
        try {
            // The application role need not read Flyway's owner-only schema history. Check the actual table,
            // columns and valid partitioned indexes as visible to this service's connection, once at startup.
            boolean ready = Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT (SELECT count(*) FROM pg_catalog.pg_attribute a
                               WHERE a.attrelid = pg_catalog.to_regclass('messaging_message')
                                 AND NOT a.attisdropped
                                 AND a.attname IN ('send_fingerprint','send_delivered','send_request_id')) = 3
                       AND EXISTS (SELECT 1 FROM pg_catalog.pg_index i
                               WHERE i.indrelid = pg_catalog.to_regclass('messaging_message')
                                 AND i.indexrelid = pg_catalog.to_regclass('messaging_message_send_receipt_unique')
                                 AND i.indisvalid AND i.indisready AND i.indisunique AND i.indnkeyatts = 3
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,1,true) = 'conversation_id'
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,2,true) = 'sender_id'
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,3,true) = 'client_id'
                                 AND pg_catalog.pg_get_expr(i.indpred,i.indrelid) = '(send_fingerprint IS NOT NULL)')
                       AND EXISTS (SELECT 1 FROM pg_catalog.pg_index i
                               WHERE i.indrelid = pg_catalog.to_regclass('messaging_message')
                                 AND i.indexrelid = pg_catalog.to_regclass('messaging_message_client_lookup_idx')
                                 AND i.indisvalid AND i.indisready AND i.indnkeyatts = 3
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,1,true) = 'conversation_id'
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,2,true) = 'sender_id'
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,3,true) = 'client_id'
                                 AND pg_catalog.pg_get_expr(i.indpred,i.indrelid) = '(client_id IS NOT NULL)')
                    """, Boolean.class));
            if (!ready) log.warn("Keyed message replay disabled: required receipt schema is not verified");
            return ready;
        } catch (DataAccessException e) {
            log.warn("Keyed message replay disabled: receipt schema check unavailable");
            return false;
        }
    }
}
