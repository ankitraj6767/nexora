package com.nexora.platform.persistence;

/**
 * A {@code json} or {@code jsonb} column value, still in its text form.
 *
 * <h2>Why this type exists rather than a driver check</h2>
 * PostgreSQL hands a {@code jsonb} column back as a {@code PGobject} whose {@code toString} is JSON. A serialiser
 * that did not know that would write the whole document as a JSON <em>string</em> — an escaped document nested
 * inside a field, technically valid and unusable. So something has to recognise it.
 *
 * <p>The obvious way is {@code value instanceof org.postgresql.util.PGobject} at the point of serialisation, and it
 * is wrong twice. It puts a compile-time dependency on the JDBC driver into whatever module happens to serialise —
 * the driver is a runtime dependency here, and it should stay one, because a module that imports it is a module
 * that could start writing vendor SQL. And it makes the serialiser responsible for knowing a fact about the
 * database, which is the wrong side of the boundary: only the code that ran the query knows the column was
 * {@code jsonb}.
 *
 * <p>So {@link TableExporter} reads {@code ResultSetMetaData}, sees the type name, and wraps the text in this. The
 * signal is then explicit and the serialiser needs no knowledge of PostgreSQL at all.
 *
 * @param value the raw JSON text, exactly as the database returned it. Never null — a null column stays null
 *              rather than becoming a {@code RawJson} wrapping null
 */
public record RawJson(String value) {

    public RawJson {
        if (value == null) {
            throw new IllegalArgumentException(
                    "A null json column must stay null rather than becoming an empty RawJson");
        }
    }
}
