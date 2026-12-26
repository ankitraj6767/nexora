package com.nexora.posts.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/** This table never holds post text, rendered receipts or a replayable credential. */
@Repository
public class TextPostCreateReceiptStore {
    private final JdbcTemplate jdbc;

    public TextPostCreateReceiptStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Optional<Receipt> find(UUID owner, UUID key) {
        return jdbc.query("""
                SELECT post_id, request_fingerprint, receipt_fingerprint
                  FROM posts_text_create_receipt WHERE owner_id=? AND client_request_id=?
                """, (row, index) -> new Receipt(row.getObject("post_id", UUID.class),
                row.getBytes("request_fingerprint"), row.getBytes("receipt_fingerprint")), owner, key)
                .stream().findFirst();
    }

    /** Within the transaction that owns the account lock, its post and its outbox event. */
    public void record(UUID owner, UUID key, UUID postId, byte[] requestFingerprint, byte[] receiptFingerprint,
                       Instant createdAt, Instant expiresAt) {
        jdbc.update("""
                INSERT INTO posts_text_create_receipt
                  (owner_id,client_request_id,post_id,request_fingerprint,receipt_fingerprint,created_at,expires_at)
                VALUES (?,?,?,?,?,?,?)
                """, owner, key, postId, requestFingerprint, receiptFingerprint,
                Timestamp.from(createdAt), Timestamp.from(expiresAt));
    }

    /** One bounded statement, safe across concurrent worker instances. */
    public int purgeExpired(Instant now, int limit) {
        return jdbc.update("""
                WITH due AS (
                    SELECT owner_id,client_request_id FROM posts_text_create_receipt
                     WHERE expires_at<=? ORDER BY expires_at,owner_id,client_request_id
                     LIMIT ? FOR UPDATE SKIP LOCKED
                )
                DELETE FROM posts_text_create_receipt r USING due
                 WHERE r.owner_id=due.owner_id AND r.client_request_id=due.client_request_id
                """, Timestamp.from(now), limit);
    }

    public record Receipt(UUID postId, byte[] requestFingerprint, byte[] receiptFingerprint) {
    }
}
