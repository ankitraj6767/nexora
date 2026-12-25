package com.nexora.meta;

import com.nexora.testing.ThrowawayPostgres;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.assertThat;

/** Actual disposable PostgreSQL receipt schema and application-role catalog visibility. */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
class KeyedMessageReplayCapabilityDbTest {
    @Test void migratedSchemaSupportsExplicitOptInForTheApplicationRole() {
        var jdbc=ThrowawayPostgres.jdbc();
        new TransactionTemplate(ThrowawayPostgres.transactions()).executeWithoutResult(s -> {
            jdbc.execute("SET LOCAL ROLE nexora_app");
            assertThat(new KeyedMessageReplayCapability(false,jdbc).available()).isFalse();
            assertThat(new KeyedMessageReplayCapability(true,jdbc).available()).isTrue();
        });
    }

    @Test void legacyOrIncompleteReceiptSchemaStaysFalseEvenWhenOptedIn() {
        var jdbc=ThrowawayPostgres.jdbc();
        new TransactionTemplate(ThrowawayPostgres.transactions()).executeWithoutResult(s -> {
            // A transaction-local temporary table shadows the real migrated table. No durable schema is changed.
            jdbc.execute("CREATE TEMP TABLE messaging_message (conversation_id uuid, sender_id uuid, client_id varchar(64)) ON COMMIT DROP");
            jdbc.execute("SET LOCAL search_path TO pg_temp, pg_catalog");
            assertThat(new KeyedMessageReplayCapability(true,jdbc).available()).isFalse();
            jdbc.execute("ALTER TABLE pg_temp.messaging_message ADD COLUMN send_fingerprint varchar(64), ADD COLUMN send_delivered boolean, ADD COLUMN send_request_id uuid");
            assertThat(new KeyedMessageReplayCapability(true,jdbc).available()).isFalse();
            // Deliberately incomplete index shape remains false, and the real table/indexes are untouched.
            jdbc.execute("CREATE UNIQUE INDEX messaging_message_send_receipt_unique ON pg_temp.messaging_message(conversation_id,sender_id,client_id) WHERE send_fingerprint IS NOT NULL");
            assertThat(new KeyedMessageReplayCapability(true,jdbc).available()).isFalse();
        });
        assertThat(new KeyedMessageReplayCapability(true,jdbc).available()).isTrue();
    }
}
