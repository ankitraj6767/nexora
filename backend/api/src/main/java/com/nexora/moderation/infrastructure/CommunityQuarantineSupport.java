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
        available = optedIn && (replicaUrl == null || replicaUrl.isBlank()) && reasonCodesMatch() && schemaReady(jdbc);
    }

    @Override
    public boolean available() {
        return available;
    }

    private static boolean reasonCodesMatch() {
        var moderation = java.util.Arrays.stream(com.nexora.moderation.api.ReportReason.values())
                .map(Enum::name).collect(java.util.stream.Collectors.toUnmodifiableSet());
        var publicCodes = java.util.Arrays.stream(com.nexora.communities.api.CommunityQuarantine.PublicReasonCode.values())
                .map(Enum::name).collect(java.util.stream.Collectors.toUnmodifiableSet());
        boolean ready = moderation.equals(publicCodes);
        if (!ready) log.warn("Community quarantine disabled: public reason catalogue mismatch");
        return ready;
    }

    private static boolean schemaReady(JdbcTemplate jdbc) {
        try {
            boolean ready = Boolean.TRUE.equals(jdbc.queryForObject("""
                    SELECT (SELECT count(*) FROM pg_catalog.pg_attribute a
                         WHERE a.attrelid = pg_catalog.to_regclass('communities_community')
                           AND NOT a.attisdropped AND a.attname IN
                           ('quarantined_at','quarantine_case_id','quarantine_decision_id','quarantine_expires_at',
                            'quarantine_public_reason_code')) = 5
                      AND (SELECT count(*) FROM pg_catalog.pg_attribute a
                         WHERE a.attrelid = pg_catalog.to_regclass('moderation_decision')
                           AND NOT a.attisdropped AND a.attname IN ('community_enforcement_version',
                             'quarantine_owner_explanation','quarantine_owner_remediation')) = 3
                      AND (SELECT count(*) FROM pg_catalog.pg_attribute a
                         WHERE a.attrelid = pg_catalog.to_regclass('moderation_enforcement')
                           AND NOT a.attisdropped AND a.attname IN ('quarantine_community_id',
                             'quarantine_owner_explanation','quarantine_owner_remediation')) = 3
                      AND (SELECT count(*) FROM pg_catalog.pg_attribute a
                         WHERE a.attrelid = pg_catalog.to_regclass('communities_quarantine_receipt')
                           AND NOT a.attisdropped AND a.attname IN
                           ('decision_id','community_id','case_id','applied_at','expires_at','ended_at','end_reason','public_reason_code')) = 8
                      AND (SELECT count(*) FROM pg_catalog.pg_constraint c
                         WHERE c.convalidated AND (
                           (c.conrelid = pg_catalog.to_regclass('communities_community')
                             AND c.conname IN ('communities_quarantine_provenance_valid','communities_quarantine_public_reason_valid'))
                           OR (c.conrelid = pg_catalog.to_regclass('moderation_decision')
                             AND c.conname IN ('moderation_community_enforcement_version_valid','moderation_quarantine_owner_text_valid'))
                           OR (c.conrelid = pg_catalog.to_regclass('moderation_enforcement')
                             AND c.conname='moderation_enforcement_quarantine_owner_notice_valid')
                           OR (c.conrelid = pg_catalog.to_regclass('communities_quarantine_receipt')
                             AND c.conname IN ('communities_quarantine_receipt_duration_valid',
                                  'communities_quarantine_receipt_end_valid','communities_quarantine_receipt_public_reason_valid')))) = 8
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
