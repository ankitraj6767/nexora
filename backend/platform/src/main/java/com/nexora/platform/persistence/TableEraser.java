package com.nexora.platform.persistence;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.regex.Pattern;
import java.util.UUID;

/**
 * Deletes every row referencing a user from a named table.
 *
 * <p>The whole reason this exists rather than fifteen modules each writing their own
 * {@code DELETE FROM … WHERE user_id = ?} is that the table and column names in an account-erasure path are
 * necessarily <em>data</em> — a participant declares which tables it owns, and the erasure runs over that list.
 * Any code that builds SQL from a string is one careless caller away from taking the string from somewhere
 * else, so this class refuses an identifier that is not a plain lower-case name. That is a structural
 * guarantee rather than a review comment.
 *
 * <p>Bulk JDBC rather than JPA, deliberately. Loading tens of thousands of entities to delete them one at a
 * time would make erasing an active account a multi-minute operation with a transaction to match — and the
 * entities are never read, so every bit of that work is wasted. The tables belong to the modules calling this;
 * nothing here crosses an ownership boundary.
 *
 * <p>No cascade handling. PostgreSQL foreign keys inside a module do the cascading, and cross-module references
 * are bare UUIDs with no FK by design ({@code MODULE_BOUNDARIES.md} rule 3), so each participant must list its
 * own dependent tables in the right order. That is a real obligation on the participant and the reason
 * {@code AccountErasure#tablesCovered} exists: it is checkable.
 */
@Component
public class TableEraser {

    private static final Logger log = LoggerFactory.getLogger(TableEraser.class);

    /**
     * A plain unquoted lower-case SQL identifier.
     *
     * <p>Deliberately narrower than what PostgreSQL accepts. Every table in this schema matches it, so the
     * restriction costs nothing and removes the entire class of question "could this identifier be hostile".
     */
    private static final Pattern IDENTIFIER = Pattern.compile("[a-z][a-z0-9_]{0,62}");

    private final JdbcTemplate jdbc;

    public TableEraser(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * {@code DELETE FROM table WHERE column = userId}.
     *
     * @return rows removed. Zero is a normal result on a re-run — every participant must be idempotent, so the
     *         second pass over an already-erased account deletes nothing and that is success, not a problem
     */
    public int eraseBy(String table, String column, UUID userId) {
        requireIdentifier(table);
        requireIdentifier(column);
        int removed = jdbc.update("DELETE FROM " + table + " WHERE " + column + " = ?", userId);
        if (removed > 0) {
            log.debug("Erased {} row(s) from {} by {}", removed, table, column);
        }
        return removed;
    }

    /**
     * {@code DELETE FROM table WHERE any of columns = userId}.
     *
     * <p>Needed because a symmetric relationship stores the account on either side: a follow row names a
     * follower and a followee, and erasing only one column would leave every edge pointing <em>at</em> the
     * deleted account intact. A follow to nobody is not a leftover to be tidied later — it is a row that still
     * says a specific person followed someone.
     */
    public int eraseByAny(String table, List<String> columns, UUID userId) {
        requireIdentifier(table);
        if (columns == null || columns.isEmpty()) {
            throw new IllegalArgumentException("At least one column is required");
        }
        columns.forEach(TableEraser::requireIdentifier);

        StringBuilder sql = new StringBuilder("DELETE FROM ").append(table).append(" WHERE ");
        Object[] args = new Object[columns.size()];
        for (int i = 0; i < columns.size(); i++) {
            if (i > 0) {
                sql.append(" OR ");
            }
            sql.append(columns.get(i)).append(" = ?");
            args[i] = userId;
        }
        int removed = jdbc.update(sql.toString(), args);
        if (removed > 0) {
            log.debug("Erased {} row(s) from {}", removed, table);
        }
        return removed;
    }

    /**
     * {@code DELETE FROM table WHERE column IN (SELECT pk FROM parent WHERE ownerColumn = userId)}.
     *
     * <p>For a child table that has no user column of its own — a poll option belongs to a poll, which belongs
     * to a post, which belongs to an author. Expressed as a subquery rather than two round trips because the
     * intermediate ids are of no interest and could be numerous.
     */
    public int eraseByParent(String table, String foreignKey,
                             String parentTable, String parentKey, String parentOwnerColumn,
                             UUID userId) {
        requireIdentifier(table);
        requireIdentifier(foreignKey);
        requireIdentifier(parentTable);
        requireIdentifier(parentKey);
        requireIdentifier(parentOwnerColumn);

        int removed = jdbc.update(
                "DELETE FROM " + table + " WHERE " + foreignKey + " IN ("
                        + "SELECT " + parentKey + " FROM " + parentTable
                        + " WHERE " + parentOwnerColumn + " = ?)",
                userId);
        if (removed > 0) {
            log.debug("Erased {} row(s) from {} via {}", removed, table, parentTable);
        }
        return removed;
    }

    /**
     * {@code UPDATE table SET column = NULL WHERE column = userId}.
     *
     * <p>For a reference to the account held on a row that belongs to somebody else. A mention of the deleted
     * account inside another person's post is the clear case: the row records where in <em>their</em> text the
     * mention sits, so deleting it corrupts their post, and keeping the id means the post still points at a
     * person who asked to be erased. Nulling the pointer erases the link and leaves their writing alone.
     *
     * <p>Counted in {@code rowsRemoved} like a delete. From the account's point of view the reference to them
     * is gone, which is the thing being counted.
     */
    public int nullifyBy(String table, String column, UUID userId) {
        requireIdentifier(table);
        requireIdentifier(column);
        int updated = jdbc.update(
                "UPDATE " + table + " SET " + column + " = NULL WHERE " + column + " = ?", userId);
        if (updated > 0) {
            log.debug("Cleared {} reference(s) to the account in {}.{}", updated, table, column);
        }
        return updated;
    }

    /**
     * {@code UPDATE table SET each of columns = NULL WHERE ownerColumn = userId}.
     *
     * <p>Distinct from {@link #nullifyBy}, and the difference is which column identifies the row.
     * {@code nullifyBy} clears a column that <em>is</em> the reference to the account, on a row belonging to
     * somebody else. This clears <em>other</em> columns on a row that belongs to the account and is being kept.
     *
     * <p>The case it exists for is a retained row that points at something destroyed. A deletion keeps
     * {@code privacy_data_request} as proof the deletion happened, but the export archive it names has just been
     * deleted from object storage — so the row must stop naming it, or it advertises a download that cannot
     * happen and leaves a key a future storage sweep would try to interpret.
     *
     * @return rows updated, counted once per row rather than once per column
     */
    public int clearColumnsBy(String table, List<String> columns, String ownerColumn, UUID userId) {
        requireIdentifier(table);
        requireIdentifier(ownerColumn);
        if (columns == null || columns.isEmpty()) {
            throw new IllegalArgumentException("At least one column to clear is required");
        }
        columns.forEach(TableEraser::requireIdentifier);

        String assignments = columns.stream()
                .map(column -> column + " = NULL")
                .collect(java.util.stream.Collectors.joining(", "));

        int updated = jdbc.update(
                "UPDATE " + table + " SET " + assignments + " WHERE " + ownerColumn + " = ?", userId);
        if (updated > 0) {
            log.debug("Cleared {} on {} row(s) of {}", columns, updated, table);
        }
        return updated;
    }

    /** Counts what is left, so a participant can verify its own work rather than assume it. */
    public long countBy(String table, String column, UUID userId) {
        requireIdentifier(table);
        requireIdentifier(column);
        Long count = jdbc.queryForObject(
                "SELECT count(*) FROM " + table + " WHERE " + column + " = ?", Long.class, userId);
        return count == null ? 0L : count;
    }

    private static void requireIdentifier(String identifier) {
        if (identifier == null || !IDENTIFIER.matcher(identifier).matches()) {
            // An IllegalArgumentException rather than a NexoraException: this is never a user's fault and
            // never presentable. It means a participant declared a table name this class will not build SQL
            // from, which is a bug to fix at the call site.
            throw new IllegalArgumentException(
                    "Not a plain lower-case SQL identifier: " + identifier);
        }
    }
}
