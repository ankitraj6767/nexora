package com.nexora.platform.crypto;

import org.springframework.jdbc.core.JdbcTemplate;

import java.util.List;

/** Keyset reads and compare-and-swap writes over one {@link SealedColumn}. The seam the worker is tested through. */
interface SealedRowStore {

    record Row(Object id, byte[] value) {
    }

    /** Rows with an id greater than {@code afterId} (all, when null), in id order. */
    List<Row> page(SealedColumn column, Object afterId, int limit);

    /**
     * Replaces the value only if it still equals {@code expected}.
     *
     * <p>Compare-and-swap, so a user re-enrolling between the read and the write keeps their new seed — which was
     * sealed with the active key anyway — instead of having it overwritten with a re-seal of the old one.
     *
     * @return whether the row was changed
     */
    boolean replace(SealedColumn column, Object id, byte[] expected, byte[] replacement);

    /** The JDBC implementation. */
    final class Jdbc implements SealedRowStore {

        private final JdbcTemplate jdbc;

        Jdbc(JdbcTemplate jdbc) {
            this.jdbc = jdbc;
        }

        @Override
        public List<Row> page(SealedColumn c, Object afterId, int limit) {
            String select = "SELECT " + c.idColumn() + ", " + c.valueColumn() + " FROM " + c.table();
            String order = " ORDER BY " + c.idColumn() + " LIMIT ?";
            return afterId == null
                    ? jdbc.query(select + order, (rs, i) -> new Row(rs.getObject(1), rs.getBytes(2)), limit)
                    : jdbc.query(select + " WHERE " + c.idColumn() + " > ?" + order,
                            (rs, i) -> new Row(rs.getObject(1), rs.getBytes(2)), afterId, limit);
        }

        @Override
        public boolean replace(SealedColumn c, Object id, byte[] expected, byte[] replacement) {
            return jdbc.update("UPDATE " + c.table() + " SET " + c.valueColumn() + " = ? WHERE " + c.idColumn()
                    + " = ? AND " + c.valueColumn() + " = ?", replacement, id, expected) == 1;
        }
    }
}
