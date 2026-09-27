package com.nexora.users.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/** The staff list over {@code privacy_data_request}: ids and lifecycle only, never the export object key. */
@Component
public class DataRequestAdminStore {

    private final JdbcTemplate jdbc;

    public DataRequestAdminStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public List<UUID> page(String type, String status, UUID userId, Instant cursorAt, UUID cursorId, int fetch) {
        StringBuilder sql = new StringBuilder("SELECT id FROM privacy_data_request WHERE 1 = 1");
        List<Object> args = new ArrayList<>();
        if (type != null) {
            sql.append(" AND request_type = ?");
            args.add(type);
        }
        if (status != null) {
            sql.append(" AND status = ?");
            args.add(status);
        }
        if (userId != null) {
            sql.append(" AND user_id = ?");
            args.add(userId);
        }
        if (cursorAt != null) {
            sql.append(" AND (date_trunc('milliseconds', created_at), id) < (?, ?)");
            args.add(Timestamp.from(cursorAt));
            args.add(cursorId);
        }
        sql.append(" ORDER BY date_trunc('milliseconds', created_at) DESC, id DESC LIMIT ?");
        args.add(fetch);
        return jdbc.queryForList(sql.toString(), UUID.class, args.toArray());
    }
}
