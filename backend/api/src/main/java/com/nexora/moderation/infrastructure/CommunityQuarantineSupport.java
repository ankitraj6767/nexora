package com.nexora.moderation.infrastructure;

import com.nexora.moderation.api.CommunityQuarantineCapability;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/** Startup-only proof; no new decisions on absent schema or configured read replicas. */
@Component
@DependsOnDatabaseInitialization
public class CommunityQuarantineSupport implements CommunityQuarantineCapability {
    private static final Logger log = LoggerFactory.getLogger(CommunityQuarantineSupport.class);
    private final boolean available;

    public CommunityQuarantineSupport(@Value("${NEXORA_COMMUNITY_QUARANTINE_ENABLED:false}") boolean optedIn,
                                      @Value("${nexora.datasource.replica.url:}") String replicaUrl,
                                      JdbcTemplate jdbc) {
        if (optedIn && replicaUrl != null && !replicaUrl.isBlank()) {
            log.warn("Community quarantine disabled: primary-only database routing required");
        }
        available = optedIn && (replicaUrl == null || replicaUrl.isBlank()) && schemaReady(jdbc);
    }

    @Override
    public boolean available() {
        return available;
    }

    private static boolean schemaReady(JdbcTemplate jdbc) {
        try {
            boolean ready = Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT (SELECT count(*) FROM pg_catalog.pg_attribute a
                         WHERE a.attrelid = pg_catalog.to_regclass('communities_community')
                           AND NOT a.attisdropped AND a.attname IN
                           ('quarantined_at','quarantine_case_id','quarantine_decision_id','quarantine_expires_at')) = 4
                      AND (SELECT count(*) FROM pg_catalog.pg_attribute a
                         WHERE a.attrelid = pg_catalog.to_regclass('moderation_decision')
                           AND NOT a.attisdropped AND a.attname = 'community_enforcement_version') = 1
                      AND (SELECT count(*) FROM pg_catalog.pg_attribute a
                         WHERE a.attrelid = pg_catalog.to_regclass('communities_quarantine_receipt')
                           AND NOT a.attisdropped AND a.attname IN
                           ('decision_id','community_id','case_id','applied_at','expires_at','ended_at','end_reason')) = 7
                      AND (SELECT count(*) FROM pg_catalog.pg_constraint c
                         WHERE c.convalidated AND (
                           (c.conrelid = pg_catalog.to_regclass('communities_community')
                             AND c.conname='communities_quarantine_provenance_valid')
                           OR (c.conrelid = pg_catalog.to_regclass('moderation_decision')
                             AND c.conname='moderation_community_enforcement_version_valid')
                           OR (c.conrelid = pg_catalog.to_regclass('communities_quarantine_receipt')
                             AND c.conname IN ('communities_quarantine_receipt_duration_valid',
                                  'communities_quarantine_receipt_end_valid')))) = 4
                      AND EXISTS (SELECT 1 FROM pg_catalog.pg_index i
                         WHERE i.indrelid = pg_catalog.to_regclass('communities_quarantine_receipt')
                           AND i.indisprimary AND i.indisvalid AND i.indisready AND i.indnkeyatts=1
                           AND pg_catalog.pg_get_indexdef(i.indexrelid,1,true)='decision_id')
                      AND (SELECT count(*) FROM pg_catalog.pg_index i
                         WHERE i.indrelid = pg_catalog.to_regclass('communities_community')
                           AND i.indisvalid AND i.indisready AND i.indexrelid IN (
                             pg_catalog.to_regclass('communities_quarantine_decision_unique'),
                             pg_catalog.to_regclass('communities_quarantine_expiry_idx'),
                             pg_catalog.to_regclass('communities_discovery_current_keyset_idx'))) = 3
                    """, Boolean.class));
            if (!ready) log.warn("Community quarantine disabled: required schema is not verified");
            return ready;
        } catch (DataAccessException failure) {
            log.warn("Community quarantine disabled: schema check unavailable");
            return false;
        }
    }
}
