package com.nexora.posts.infrastructure;

import com.nexora.posts.api.KeyedTextPostCreateCapability;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** Default off. Enable only after every API instance supports this route and its receipt schema. */
@Component
@DependsOnDatabaseInitialization
public class KeyedTextPostCreateSupport implements KeyedTextPostCreateCapability {
    private static final Logger log = LoggerFactory.getLogger(KeyedTextPostCreateSupport.class);
    private final boolean available;

    public KeyedTextPostCreateSupport(
            @Value("${NEXORA_KEYED_TEXT_POST_CREATE_ENABLED:false}") boolean optedIn, JdbcTemplate jdbc) {
        available = optedIn && schemaReady(jdbc);
    }

    @Override
    public boolean available() {
        return available;
    }

    private static boolean schemaReady(JdbcTemplate jdbc) {
        try {
            boolean ready = Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT (SELECT count(*) FROM pg_catalog.pg_attribute a
                               WHERE a.attrelid = pg_catalog.to_regclass('posts_text_create_receipt')
                                 AND NOT a.attisdropped AND a.attnotnull
                                 AND a.attname IN ('owner_id','client_request_id','post_id',
                                      'request_fingerprint','receipt_fingerprint','created_at','expires_at')) = 7
                       AND EXISTS (SELECT 1 FROM pg_catalog.pg_index i
                               WHERE i.indrelid = pg_catalog.to_regclass('posts_text_create_receipt')
                                 AND i.indexrelid = pg_catalog.to_regclass('posts_text_create_receipt_pkey')
                                 AND i.indisvalid AND i.indisready AND i.indisunique AND i.indnkeyatts = 2
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,1,true) = 'owner_id'
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,2,true) = 'client_request_id')
                       AND EXISTS (SELECT 1 FROM pg_catalog.pg_index i
                               WHERE i.indrelid = pg_catalog.to_regclass('posts_text_create_receipt')
                                 AND i.indexrelid = pg_catalog.to_regclass('posts_text_create_receipt_expiry_idx')
                                 AND i.indisvalid AND i.indisready AND i.indnkeyatts = 3
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,1,true) = 'expires_at'
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,2,true) = 'owner_id'
                                 AND pg_catalog.pg_get_indexdef(i.indexrelid,3,true) = 'client_request_id')
                    """, Boolean.class));
            if (!ready) log.warn("Keyed text create disabled: required receipt schema is not verified");
            return ready;
        } catch (DataAccessException failure) {
            log.warn("Keyed text create disabled: receipt schema check unavailable");
            return false;
        }
    }
}
