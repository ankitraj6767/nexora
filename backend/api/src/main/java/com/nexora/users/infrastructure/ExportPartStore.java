package com.nexora.users.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * {@code privacy_data_request_part} (V1047): one row per ZIP of a finished export.
 *
 * <p>Part 1 is mirrored onto the request row ({@code export_object_key}, {@code manifest_hash}), which is what keeps the
 * single-part contract and every reader of that row working; this table is where parts 2..N — and the size of each —
 * live. An export finished before V1047 has no rows here and is a single part described by its request row alone.
 */
@Component
public class ExportPartStore {

    private final JdbcTemplate jdbc;

    public ExportPartStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** One stored part. */
    public record StoredPart(int partNumber, String objectKey, byte[] manifestHash, long byteSize) {
        @Override
        public String toString() {
            return "StoredPart[" + partNumber + ", " + byteSize + " bytes]";
        }
    }

    /** Replaces every part of a request. A rerun can produce fewer parts than the run it replaces. */
    public void replace(UUID requestId, List<StoredPart> parts) {
        jdbc.update("DELETE FROM privacy_data_request_part WHERE request_id = ?", requestId);
        for (StoredPart part : parts) {
            jdbc.update("""
                    INSERT INTO privacy_data_request_part (request_id, part_number, object_key, manifest_hash, byte_size)
                    VALUES (?, ?, ?, ?, ?)
                    """, requestId, part.partNumber(), part.objectKey(), part.manifestHash(), part.byteSize());
        }
    }

    /** Every part of a request, in order. Empty for an export that predates parts. */
    public List<StoredPart> list(UUID requestId) {
        return jdbc.query("""
                SELECT part_number, object_key, manifest_hash, byte_size
                  FROM privacy_data_request_part
                 WHERE request_id = ?
                 ORDER BY part_number
                """, (rs, row) -> new StoredPart(rs.getInt("part_number"), rs.getString("object_key"),
                rs.getBytes("manifest_hash"), rs.getLong("byte_size")), requestId);
    }

    public Optional<StoredPart> find(UUID requestId, int partNumber) {
        return list(requestId).stream().filter(part -> part.partNumber() == partNumber).findFirst();
    }

    /** Forgets every part once the objects are gone. */
    public void deleteFor(UUID requestId) {
        jdbc.update("DELETE FROM privacy_data_request_part WHERE request_id = ?", requestId);
    }
}
