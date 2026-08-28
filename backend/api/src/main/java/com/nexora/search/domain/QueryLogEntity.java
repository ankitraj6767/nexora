package com.nexora.search.domain;

import com.nexora.platform.id.Uuid7;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.UUID;

/**
 * One search, recorded for aggregate analysis.
 *
 * <h2>The text is hashed, and that is the whole design of this table</h2>
 * The question this table answers is "which searches return nothing", because a zero-result query is either
 * a gap in the index or a person who cannot find something that exists. Answering it needs to group
 * identical queries; it does not need to read them.
 *
 * <p>So the text is stored as a SHA-256 hash. Identical queries hash identically, which is all grouping
 * requires, and the row cannot be turned back into a sentence. That matters because a search log is one of
 * the most sensitive things a social platform holds — people search for illnesses, for lawyers, for their
 * exes — and this table is not scoped to any user, so it would otherwise be a cross-account record of what
 * everybody was curious about ({@code EVENT_SCHEMA.md} §1.1).
 *
 * <p>The hash is <b>not</b> peppered, and that is a deliberate limitation rather than an oversight: a
 * pepper would defeat a dictionary attack on the hashes, and it would also make the table unusable for the
 * one thing it exists for, since correlating with anything requires being able to recompute a hash. The
 * mitigation is retention rather than cryptography — the partition is dropped on schedule. Recorded here so
 * nobody mistakes this for a strong anonymisation claim.
 *
 * <p>{@link #queryLength} is stored separately because a length distribution is genuinely useful (very long
 * queries are usually pasted text, which needs different handling) and cannot be recovered from a hash.
 */
@Entity
@Table(name = "search_query_log")
public class QueryLogEntity {

    @Id
    @Column(name = "id", nullable = false, updatable = false)
    private UUID id;

    @Column(name = "query_hash", nullable = false, updatable = false)
    private byte[] queryHash;

    @Column(name = "query_length", nullable = false, updatable = false)
    private short queryLength;

    @Column(name = "query_language", length = 10, updatable = false)
    private String queryLanguage;

    @Column(name = "search_type", nullable = false, length = 24, updatable = false)
    private String searchType;

    @Column(name = "result_count", nullable = false, updatable = false)
    private int resultCount;

    @Column(name = "latency_ms", updatable = false)
    private Integer latencyMs;

    @Column(name = "had_correction", nullable = false, updatable = false)
    private boolean hadCorrection;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    protected QueryLogEntity() {
        // JPA
    }

    private QueryLogEntity(UUID id, byte[] queryHash, short queryLength, String searchType,
                           int resultCount, Integer latencyMs, Instant createdAt) {
        this.id = id;
        this.queryHash = queryHash;
        this.queryLength = queryLength;
        this.searchType = searchType;
        this.resultCount = resultCount;
        this.latencyMs = latencyMs;
        this.createdAt = createdAt;
    }

    public static QueryLogEntity of(String query, String searchType, int resultCount,
                                    Integer latencyMs, Instant now) {
        return new QueryLogEntity(
                Uuid7.generate(),
                sha256(query),
                (short) Math.min(Short.MAX_VALUE,
                        com.nexora.platform.text.LinearScanner.codePointLength(query)),
                searchType,
                resultCount,
                latencyMs,
                now);
    }

    private static byte[] sha256(String value) {
        try {
            return MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is required by every JVM", e);
        }
    }

    public UUID getId() {
        return id;
    }

    public short getQueryLength() {
        return queryLength;
    }

    public String getSearchType() {
        return searchType;
    }

    public int getResultCount() {
        return resultCount;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    /** Never prints the hash: it is a handle on user content even though it is not the content. */
    @Override
    public String toString() {
        return "QueryLogEntity[id=%s, type=%s, results=%d]".formatted(id, searchType, resultCount);
    }
}
