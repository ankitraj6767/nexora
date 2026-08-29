package com.nexora.platform.persistence;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/**
 * Streams every row referencing a user out of a named table, one column allow-list at a time.
 *
 * <p>The read-side counterpart to {@link TableEraser}, and it exists for the same reason: the table and column
 * names on a subject-access path are necessarily <em>data</em>, because each module declares what it owns and a
 * generic worker walks the declarations. Any code that builds SQL from strings is one careless caller away from
 * taking the string from a request, so this class refuses an identifier that is not a plain lower-case name.
 *
 * <h2>Columns are an allow-list, and there is no {@code SELECT *}</h2>
 * This is the single most important decision in the class, and it is the opposite of what is convenient.
 * {@code SELECT *} would make every participant two lines long and would keep working as the schema grew — which
 * is precisely the danger. The day somebody adds {@code auth_credential.password_hash}-shaped column to a table
 * that is already exported, {@code SELECT *} puts it in an archive we hand to whoever asked, and nothing fails.
 *
 * <p>An allow-list fails in the other direction: a column added and not declared is simply absent from the
 * archive. That is a gap in a data right, which is a real cost — so {@link #assertColumnsExist} makes the
 * <em>opposite</em> mistake loud. A declared column that no longer exists throws at export time rather than
 * silently narrowing what somebody receives, because a rename that quietly drops a dataset is indistinguishable
 * from a dataset that was always empty.
 *
 * <h2>Streaming, and why the caller must be in a transaction</h2>
 * A row callback plus a fetch size, not a {@code List}. An export reads most of an account, and materialising
 * somebody's entire message history to serialise it a row at a time is the one place in this system where the
 * heap cost scales with how much a single user has done.
 *
 * <p>PostgreSQL's JDBC driver only honours {@code setFetchSize} when autocommit is off, so a caller outside a
 * transaction gets the whole result set in memory and no error. That failure is invisible until an account large
 * enough to matter arrives, so {@link #exportBy} does not trust the caller to remember: it checks, and throws.
 */
@Component
public class TableExporter {

    private static final Logger log = LoggerFactory.getLogger(TableExporter.class);

    /** Same grammar as {@link TableEraser}: a plain unquoted lower-case SQL identifier. */
    private static final Pattern IDENTIFIER = Pattern.compile("[a-z][a-z0-9_]{0,62}");

    /**
     * Rows fetched per round trip.
     *
     * <p>Small enough that a large history never sits in the heap, large enough that a chatty account does not
     * become a per-row round trip. Not configurable: there is no operational decision here, and a knob would
     * only be an invitation to raise it until the streaming property is lost.
     */
    private static final int FETCH_SIZE = 500;

    private final JdbcTemplate jdbc;

    public TableExporter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * {@code SELECT columns FROM table WHERE ownerColumn = userId ORDER BY orderBy}, streamed to {@code sink}.
     *
     * @param columns     the allow-list. Never empty, and never {@code *} — see the class comment
     * @param orderBy     a single column to order by, or null. Present so an archive is reproducible: two
     *                    exports of an unchanged account should produce byte-identical datasets, and without an
     *                    ORDER BY PostgreSQL is free to return rows in whatever order the plan happens to yield
     * @return rows written
     */
    public long exportBy(String table,
                         List<String> columns,
                         String ownerColumn,
                         UUID userId,
                         String orderBy,
                         Consumer<Map<String, Object>> sink) {
        return export(table, columns, List.of(ownerColumn), userId, orderBy, sink);
    }

    /**
     * As {@link #exportBy}, but matching the account on any of several columns.
     *
     * <p>Needed wherever a row names two people. A follow edge has a follower and a followee, and an export that
     * only matched one column would hand somebody a list of who they follow and silently omit who follows them —
     * both halves are their social graph.
     */
    public long exportByAny(String table,
                            List<String> columns,
                            List<String> ownerColumns,
                            UUID userId,
                            String orderBy,
                            Consumer<Map<String, Object>> sink) {
        return export(table, columns, ownerColumns, userId, orderBy, sink);
    }

    private long export(String table,
                        List<String> columns,
                        List<String> ownerColumns,
                        UUID userId,
                        String orderBy,
                        Consumer<Map<String, Object>> sink) {
        requireIdentifier(table);
        requireColumns(columns);
        if (ownerColumns == null || ownerColumns.isEmpty()) {
            throw new IllegalArgumentException("At least one owner column is required");
        }
        ownerColumns.forEach(TableExporter::requireIdentifier);
        if (orderBy != null) {
            requireIdentifier(orderBy);
        }
        requireTransaction(table);

        StringBuilder sql = new StringBuilder("SELECT ")
                .append(String.join(", ", columns))
                .append(" FROM ").append(table).append(" WHERE ");
        Object[] args = new Object[ownerColumns.size()];
        for (int i = 0; i < ownerColumns.size(); i++) {
            if (i > 0) {
                sql.append(" OR ");
            }
            sql.append(ownerColumns.get(i)).append(" = ?");
            args[i] = userId;
        }
        if (orderBy != null) {
            sql.append(" ORDER BY ").append(orderBy);
        }

        long written = stream(sql.toString(), args, columns, sink);
        if (written > 0) {
            log.debug("Exported {} row(s) from {}", written, table);
        }
        return written;
    }

    /**
     * {@code SELECT columns FROM table WHERE keyColumn IN (SELECT parentKey FROM parent WHERE owner = userId)}.
     *
     * <p>For a table with no user column of its own. A conversation is reached through membership, not through
     * an owner: the account is on {@code messaging_participant} and the conversation row names nobody.
     */
    public long exportByParent(String table,
                               List<String> columns,
                               String keyColumn,
                               String parentTable,
                               String parentKeyColumn,
                               String parentOwnerColumn,
                               UUID userId,
                               String orderBy,
                               Consumer<Map<String, Object>> sink) {
        requireIdentifier(table);
        requireColumns(columns);
        requireIdentifier(keyColumn);
        requireIdentifier(parentTable);
        requireIdentifier(parentKeyColumn);
        requireIdentifier(parentOwnerColumn);
        if (orderBy != null) {
            requireIdentifier(orderBy);
        }
        requireTransaction(table);

        String sql = "SELECT " + String.join(", ", columns)
                + " FROM " + table
                + " WHERE " + keyColumn + " IN ("
                + "SELECT " + parentKeyColumn + " FROM " + parentTable
                + " WHERE " + parentOwnerColumn + " = ?)"
                + (orderBy == null ? "" : " ORDER BY " + orderBy);

        return stream(sql, new Object[]{userId}, columns, sink);
    }

    /*
     * There is deliberately no exportByParentAndOwner(...) here.
     *
     * One was written, for the caller's own messages, and deleted when `messaging` turned out to need a joined
     * `joined_at` bound that no builder of this shape can express. It is not reinstated for a hypothetical second
     * caller: an exported method that nothing calls is the failure mode this codebase keeps finding — a helper
     * that looks tested because it exists. `exportQuery` covers the general case.
     */

    /**
     * Runs one streaming query and hands each row to the sink as an ordered map.
     *
     * <p>The one place a {@code ResultSet} is read, so the {@code jsonb} handling below cannot be got right in one
     * export path and forgotten in another. Column type names come from {@code ResultSetMetaData} and are resolved
     * once per query rather than once per row — the metadata is identical for every row and calling it per row on a
     * long message history is a measurable waste.
     */
    private long stream(String sql, Object[] args, List<String> columns,
                        Consumer<Map<String, Object>> sink) {
        long[] written = {0L};
        String[] typeNames = new String[columns.size()];
        boolean[] typesResolved = {false};

        jdbc.setFetchSize(FETCH_SIZE);
        // The varargs overload, not query(String, Object[], RowCallbackHandler) — that one is deprecated in
        // Spring 6 and this repository compiles with warnings as errors.
        jdbc.query(sql, (java.sql.ResultSet rs) -> {
            if (!typesResolved[0]) {
                java.sql.ResultSetMetaData metaData = rs.getMetaData();
                for (int i = 0; i < columns.size(); i++) {
                    typeNames[i] = metaData.getColumnTypeName(i + 1);
                }
                typesResolved[0] = true;
            }

            Map<String, Object> row = new LinkedHashMap<>();
            for (int i = 0; i < columns.size(); i++) {
                String column = columns.get(i);
                String typeName = typeNames[i];
                if ("json".equalsIgnoreCase(typeName) || "jsonb".equalsIgnoreCase(typeName)) {
                    // Read as text and tag it, so the serialiser embeds the document instead of quoting it.
                    // See RawJson for why this is not an instanceof check against the driver's PGobject.
                    String raw = rs.getString(column);
                    row.put(column, raw == null ? null : new RawJson(raw));
                } else {
                    row.put(column, rs.getObject(column));
                }
            }
            sink.accept(row);
            written[0]++;
        }, args);
        return written[0];
    }

    /**
     * Streams a participant's own hand-written query.
     *
     * <p>The escape hatch, and it needs justifying against the reason {@link TableEraser} refuses interpolated
     * identifiers. That rule exists because on the erasure path table and column names arrive as <em>data</em> —
     * declared by a participant and walked by a generic saga — so any string-built SQL is one careless caller away
     * from taking its string from somewhere else.
     *
     * <p>That is not the situation here. A participant knows its own tables statically, and its module owns them
     * ({@code MODULE_BOUNDARIES.md} rule 1). A constant query written next to the module that owns the schema is
     * exactly where a join belongs; forcing it through a generic builder would mean inventing a parameterised
     * abstraction for one caller and getting a worse query out of it.
     *
     * <p>The obligation on the caller is therefore narrow and absolute: <b>{@code sql} must be a compile-time
     * constant.</b> No concatenation with anything derived from a request, a row, or configuration. Values go in
     * {@code args}, which are bound as parameters.
     *
     * @param columns the columns the query projects, in order. Used to read the result set, so it must match the
     *                {@code SELECT} list — a mismatch throws rather than silently exporting nulls
     */
    public long exportQuery(String sql, List<String> columns, Object[] args,
                            Consumer<Map<String, Object>> sink) {
        requireColumns(columns);
        if (sql == null || sql.isBlank()) {
            throw new IllegalArgumentException("A query is required");
        }
        requireTransaction("a participant query");
        return stream(sql, args == null ? new Object[0] : args, columns, sink);
    }

    /**
     * Fails if any declared column is missing from the live table.
     *
     * <p>Called once at startup rather than per export, so a rename is a boot failure on the next deploy instead
     * of a quietly shorter archive for whoever asks next. This is the check that makes the allow-list safe to
     * prefer over {@code SELECT *}: the allow-list's failure mode is omission, and omission is invisible unless
     * something looks.
     *
     * @throws IllegalStateException naming the table and the missing columns
     */
    public void assertColumnsExist(String table, List<String> columns) {
        requireIdentifier(table);
        requireColumns(columns);

        List<String> present = jdbc.queryForList(
                "SELECT column_name FROM information_schema.columns "
                        + "WHERE table_schema = current_schema() AND table_name = ?",
                String.class, table);

        if (present.isEmpty()) {
            throw new IllegalStateException(
                    "Export declares table " + table + ", which does not exist in the live schema");
        }

        List<String> missing = new ArrayList<>(columns);
        missing.removeAll(present);
        if (!missing.isEmpty()) {
            throw new IllegalStateException(
                    "Export declares column(s) " + missing + " on " + table
                            + ", which the live schema does not have. A rename that is not followed here "
                            + "silently shortens somebody's data export.");
        }
    }

    /**
     * True when {@code table} exists at all.
     *
     * <p>Used by the coverage report, which must be able to say "nothing exports this" without falling over on a
     * table that a migration has since dropped.
     */
    public boolean tableExists(String table) {
        requireIdentifier(table);
        Long count = jdbc.queryForObject(
                "SELECT count(*) FROM information_schema.tables "
                        + "WHERE table_schema = current_schema() AND table_name = ?",
                Long.class, table);
        return count != null && count > 0;
    }

    private static void requireColumns(List<String> columns) {
        if (columns == null || columns.isEmpty()) {
            throw new IllegalArgumentException(
                    "An export needs an explicit column allow-list; there is deliberately no SELECT *");
        }
        columns.forEach(TableExporter::requireIdentifier);
    }

    /**
     * Refuses to stream outside a transaction.
     *
     * <p>See the class comment: without one the fetch size is ignored, the driver buffers the whole result set,
     * and nothing reports a problem until the account is big enough to exhaust the heap.
     */
    private static void requireTransaction(String table) {
        if (!org.springframework.transaction.support.TransactionSynchronizationManager
                .isActualTransactionActive()) {
            throw new IllegalStateException(
                    "Streaming export of " + table + " was called outside a transaction. PostgreSQL ignores "
                            + "the fetch size with autocommit on, so this would buffer the entire result set "
                            + "with no error. Wrap the participant in @Transactional(readOnly = true).");
        }
    }

    private static void requireIdentifier(String identifier) {
        if (identifier == null || !IDENTIFIER.matcher(identifier).matches()) {
            throw new IllegalArgumentException(
                    "Not a plain lower-case SQL identifier: " + identifier);
        }
    }
}
