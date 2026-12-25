package com.nexora.security.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.ResultSetExtractor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** JDBC access to {@code security_link_reputation}. */
@Component
public class LinkReputationStore {

    private static final String COLUMNS =
            "id, domain, verdict, reason, created_by, created_at, updated_at, expires_at";

    private static final int DOMAIN_LOCK_CLASS = 0x4E584C52; // NXLR

    private final JdbcTemplate jdbc;

    public LinkReputationStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** Live entries whose domain is one of {@code candidates}. */
    public List<Row> liveFor(Collection<String> candidates, Instant now) {
        if (candidates.isEmpty()) {
            return List.of();
        }
        return jdbc.query("SELECT " + COLUMNS + " FROM security_link_reputation"
                        + " WHERE domain = ANY (?) AND (expires_at IS NULL OR expires_at > ?)",
                ps -> {
                    ps.setArray(1, ps.getConnection().createArrayOf("varchar", candidates.toArray()));
                    ps.setTimestamp(2, Timestamp.from(now));
                },
                mapper());
    }

    public Optional<Row> find(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM security_link_reputation WHERE id = ?", mapper(), id)
                .stream().findFirst();
    }

    /** Serialize first writes even when the canonical domain has no row yet. */
    @Transactional(propagation = Propagation.MANDATORY)
    public void lockDomain(String domain) {
        jdbc.query("SELECT pg_advisory_xact_lock(?, hashtext(?))",
                (ResultSetExtractor<Void>) rs -> null, DOMAIN_LOCK_CLASS, domain);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<Row> findForUpdate(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM security_link_reputation WHERE id = ? FOR UPDATE",
                mapper(), id).stream().findFirst();
    }

    public Optional<Row> findByDomain(String domain) {
        return jdbc.query("SELECT " + COLUMNS + " FROM security_link_reputation WHERE domain = ?", mapper(), domain)
                .stream().findFirst();
    }

    public List<Row> list(String verdict, String domainContains, Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("SELECT " + COLUMNS + " FROM security_link_reputation WHERE 1 = 1");
        List<Object> args = new ArrayList<>();
        if (verdict != null) {
            sql.append(" AND verdict = ?");
            args.add(verdict);
        }
        if (domainContains != null) {
            sql.append(" AND domain LIKE ? ESCAPE '\\'");
            args.add("%" + domainContains.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%");
        }
        if (cursorAt != null) {
            sql.append(" AND (date_trunc('milliseconds', created_at), id) < (?, ?)");
            args.add(Timestamp.from(cursorAt));
            args.add(cursorId);
        }
        sql.append(" ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC LIMIT ?");
        args.add(fetch);
        return jdbc.query(sql.toString(), mapper(), args.toArray());
    }

    public void insert(UUID id, String domain, String verdict, String reason, UUID createdBy, Instant now,
                       Instant expiresAt) {
        jdbc.update("""
                INSERT INTO security_link_reputation
                    (id, domain, verdict, reason, created_by, created_at, updated_at, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, id, domain, verdict, reason, createdBy, Timestamp.from(now), Timestamp.from(now),
                expiresAt == null ? null : Timestamp.from(expiresAt));
    }

    public boolean update(UUID id, String verdict, String reason, Instant expiresAt, Instant now) {
        return jdbc.update("""
                UPDATE security_link_reputation SET verdict = ?, reason = ?, expires_at = ?, updated_at = ?
                 WHERE id = ?
                """, verdict, reason, expiresAt == null ? null : Timestamp.from(expiresAt), Timestamp.from(now), id) == 1;
    }

    public boolean delete(UUID id) {
        return jdbc.update("DELETE FROM security_link_reputation WHERE id = ?", id) == 1;
    }

    private static RowMapper<Row> mapper() {
        return (rs, i) -> new Row(rs.getObject("id", UUID.class), rs.getString("domain"), rs.getString("verdict"),
                rs.getString("reason"), rs.getObject("created_by", UUID.class),
                rs.getTimestamp("created_at").toInstant(), rs.getTimestamp("updated_at").toInstant(),
                rs.getTimestamp("expires_at") == null ? null : rs.getTimestamp("expires_at").toInstant());
    }

    public record Row(UUID id, String domain, String verdict, String reason, UUID createdBy, Instant createdAt,
                      Instant updatedAt, Instant expiresAt) {
    }
}
