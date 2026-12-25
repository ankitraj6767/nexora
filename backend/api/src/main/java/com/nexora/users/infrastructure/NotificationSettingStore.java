package com.nexora.users.infrastructure;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.nexora.notifications.api.NotificationCategory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.users.api.NotificationPreferences;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.SQLException;
import java.sql.Savepoint;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * Reads and writes notification preferences.
 *
 * <h2>JDBC, because the column is {@code jsonb}</h2>
 * Hibernate maps a {@code String} field to a {@code jsonb} column as {@code varchar}, and PostgreSQL refuses
 * the insert. That defect took the whole moderation decision path down once already
 * ({@code moderation_decision.content_refs}), so this store writes with an explicit {@code ::jsonb} cast
 * rather than repeating it.
 *
 * <h2>An unreadable document resolves to the defaults, loudly</h2>
 * {@link #load} catches a parse failure, logs it at {@code ERROR}, and returns
 * {@link NotificationPreferences#defaults()}. That means a corrupt document makes somebody's account noisier
 * than they asked for, which is the wrong direction — but the alternative is worse in both available forms:
 * failing the request breaks every notification for that account, and returning "everything off" silently
 * suppresses the security alerts that are the one thing they must receive. Defaults plus an error log is the
 * least bad, and the log is what makes it recoverable.
 */
@Repository
public class NotificationSettingStore {

    private static final Logger log = LoggerFactory.getLogger(NotificationSettingStore.class);

    private final JdbcTemplate jdbc;
    private final ObjectMapper objectMapper;

    public NotificationSettingStore(JdbcTemplate jdbc, ObjectMapper objectMapper) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
    }

    /**
     * One account's preferences, or the defaults when it has never customised anything.
     *
     * <p>Never returns empty. A caller on the notification write path must not have to decide what an absent
     * row means, because the two plausible readings — "everything on" and "everything off" — differ by whether
     * the product works.
     */
    public NotificationPreferences load(UUID userId) {
        try {
            return readStored(userId, false);
        } catch (RuntimeException e) {
            log.error("Could not read notification preferences for {}; using defaults", userId, e);
            return NotificationPreferences.defaults();
        }
    }

    /**
     * A strict write snapshot. The first patch creates its default row within the caller's transaction; later
     * concurrent patches wait on the same user row and merge against the committed document, not a stale read.
     * Never substitute defaults for an unreadable existing document on a partial write.
     */
    @org.springframework.transaction.annotation.Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public NotificationPreferences loadForUpdate(UUID userId, Instant now) {
        try {
            jdbc.update("""
                    INSERT INTO users_notification_setting (user_id, preferences, preview_mode, updated_at)
                    VALUES (?, '{}'::jsonb, 'SENDER_ONLY', ?)
                    ON CONFLICT (user_id) DO NOTHING
                    """, userId, Timestamp.from(now));
            return jdbc.query(READ_ONE + " FOR UPDATE", rs -> {
                if (!rs.next()) throw new IllegalStateException("Missing preference write row");
                return parse(rs.getString(1), rs.getString(2), (Integer) rs.getObject(3),
                        (Integer) rs.getObject(4), true, true);
            }, userId);
        } catch (RuntimeException e) {
            log.warn("Notification preference write snapshot unavailable ({})", e.getClass().getSimpleName());
            // The caller must roll back, including a first-row insert; never continue a failed transaction.
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
    }

    /** Reads for optional outbound delivery: a missing row is known defaults; a failed read is not. */
    public Optional<NotificationPreferences> loadForDelivery(UUID userId) {
        try {
            return Optional.ofNullable(jdbc.execute((ConnectionCallback<NotificationPreferences>) connection -> {
                // A PostgreSQL statement failure poisons the enclosing transaction unless it rolls back to
                // a savepoint. Use the bound primary connection; never allocate a second pool connection.
                Savepoint beforeRead = connection.getAutoCommit() ? null : connection.setSavepoint();
                NotificationPreferences result;
                try (var statement = connection.prepareStatement(READ_ONE)) {
                    statement.setObject(1, userId);
                    try (var rows = statement.executeQuery()) {
                        result = rows.next() ? parse(rows.getString(1), rows.getString(2),
                                (Integer) rows.getObject(3), (Integer) rows.getObject(4), true)
                                : NotificationPreferences.defaults();
                    }
                } catch (SQLException | RuntimeException failed) {
                    if (beforeRead != null) {
                        try {
                            connection.rollback(beforeRead);
                            connection.releaseSavepoint(beforeRead);
                        } catch (SQLException recoveryFailure) {
                            failed.addSuppressed(recoveryFailure);
                        }
                    }
                    throw failed;
                }
                if (beforeRead != null) {
                    connection.releaseSavepoint(beforeRead);
                }
                return result;
            }));
        } catch (RuntimeException e) {
            log.warn("Notification preferences unavailable for outbound delivery ({})", e.getClass().getSimpleName());
            return Optional.empty();
        }
    }

    private static final String READ_ONE = """
            SELECT preferences::text, preview_mode, quiet_hours_start, quiet_hours_end
              FROM users_notification_setting
             WHERE user_id = ?
            """;

    private NotificationPreferences readStored(UUID userId, boolean strict) {
        return jdbc.query(READ_ONE, rs -> {
            if (!rs.next()) {
                return NotificationPreferences.defaults();
            }
            return parse(rs.getString(1), rs.getString(2),
                    (Integer) rs.getObject(3), (Integer) rs.getObject(4), strict);
        }, userId);
    }

    /**
     * Loads several accounts' preferences in one query.
     *
     * <p>Needed by anything that notifies a set of people at once — a post mentioning ten accounts, say. Absent
     * rows are filled with the defaults by the caller through {@link #load}'s contract rather than appearing as
     * missing keys, because a missing key on this path is the kind of thing that becomes a null check somebody
     * forgets.
     */
    public Map<UUID, NotificationPreferences> loadAll(java.util.Collection<UUID> userIds) {
        if (userIds == null || userIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, NotificationPreferences> resolved = new java.util.HashMap<>();
        try {
            String placeholders = String.join(",", java.util.Collections.nCopies(userIds.size(), "?"));
            jdbc.query("""
                            SELECT user_id, preferences::text, preview_mode,
                                   quiet_hours_start, quiet_hours_end
                              FROM users_notification_setting
                             WHERE user_id IN (%s)
                            """.formatted(placeholders),
                    rs -> {
                        resolved.put(
                                rs.getObject(1, UUID.class),
                                parse(rs.getString(2), rs.getString(3),
                                        (Integer) rs.getObject(4), (Integer) rs.getObject(5), false));
                    },
                    userIds.toArray());
        } catch (RuntimeException e) {
            log.error("Could not batch-read notification preferences; using defaults for all", e);
        }
        for (UUID userId : userIds) {
            resolved.putIfAbsent(userId, NotificationPreferences.defaults());
        }
        return Map.copyOf(resolved);
    }

    /**
     * Writes the whole document.
     *
     * <p>An upsert, so the first change creates the row. Critical categories are <b>stripped before writing</b>
     * rather than written and ignored at read time: a stored document saying security alerts are off would be a
     * document that looks like it means something, and somebody would eventually honour it.
     */
    public void save(UUID userId, NotificationPreferences preferences, Instant now) {
        ObjectNode document = objectMapper.createObjectNode();
        preferences.channels().forEach((category, channels) -> {
            if (category.isCritical()) {
                // Not persisted. There is no state in which these are off, so recording one would be recording
                // a lie that a future reader might act on.
                return;
            }
            ArrayNode array = document.putArray(category.name());
            channels.forEach(channel -> array.add(channel.name()));
        });

        String json;
        try {
            json = objectMapper.writeValueAsString(document);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException("Notification preferences could not be serialised", e);
        }

        jdbc.update("""
                        INSERT INTO users_notification_setting
                            (user_id, preferences, preview_mode, quiet_hours_start, quiet_hours_end,
                             updated_at)
                        VALUES (?, ?::jsonb, ?, ?, ?, ?)
                        ON CONFLICT (user_id) DO UPDATE SET
                            preferences       = EXCLUDED.preferences,
                            preview_mode      = EXCLUDED.preview_mode,
                            quiet_hours_start = EXCLUDED.quiet_hours_start,
                            quiet_hours_end   = EXCLUDED.quiet_hours_end
                        """,
                userId,
                json,
                preferences.previewMode().name(),
                preferences.quietHoursStart() == null ? null : preferences.quietHoursStart().shortValue(),
                preferences.quietHoursEnd() == null ? null : preferences.quietHoursEnd().shortValue(),
                Timestamp.from(now));
    }

    /** Removes an account's preferences, for the deletion saga. */
    public int deleteFor(UUID userId) {
        return jdbc.update("DELETE FROM users_notification_setting WHERE user_id = ?", userId);
    }

    // ------------------------------------------------------------------ internals

    private NotificationPreferences parse(String json, String previewMode,
                                          Integer quietStart, Integer quietEnd, boolean strict) {
        return parse(json, previewMode, quietStart, quietEnd, strict, false);
    }

    private NotificationPreferences parse(String json, String previewMode,
                                          Integer quietStart, Integer quietEnd, boolean strict, boolean strictWrite) {
        Map<NotificationCategory, Set<NotificationPreferences.Channel>> channels =
                new EnumMap<>(NotificationCategory.class);

        try {
            JsonNode document = objectMapper.readTree(json == null ? "{}" : json);
            if (strict && (document == null || !document.isObject())) {
                throw new IllegalStateException("Invalid preference document");
            }
            document.properties().forEach(field -> {
                NotificationCategory category;
                try {
                    category = NotificationCategory.valueOf(field.getKey());
                } catch (IllegalArgumentException e) {
                    if (strictWrite) throw new IllegalStateException("Unknown stored notification category");
                    // A category this build does not know about. Skipped rather than fatal: a document written
                    // by a newer version must not break an older one, and the effect of skipping is that the
                    // unknown category falls back to enabled.
                    log.debug("Unknown notification category '{}' in a stored document; ignoring",
                            field.getKey());
                    return;
                }
                if (category.isCritical()) {
                    // Ignored on read as well as stripped on write. Belt and braces, because the write side
                    // could be bypassed by a data fix.
                    return;
                }
                if (strict && !field.getValue().isArray()) {
                    throw new IllegalStateException("Invalid notification channel list");
                }
                Set<NotificationPreferences.Channel> enabled = new HashSet<>();
                for (JsonNode element : field.getValue()) {
                    try {
                        enabled.add(NotificationPreferences.Channel.valueOf(element.asText()));
                    } catch (IllegalArgumentException e) {
                        if (strictWrite) throw new IllegalStateException("Unknown stored notification channel");
                        log.debug("Unknown notification channel '{}'; ignoring", element.asText());
                    }
                }
                channels.put(category, Set.copyOf(enabled));
            });
        } catch (Exception e) {
            if (strict) throw new IllegalStateException("Notification preferences could not be parsed", e);
            // See the class comment: defaults plus a loud log, because the alternatives are a broken account or
            // suppressed security alerts.
            log.error("Notification preference document could not be parsed; using defaults", e);
            return NotificationPreferences.defaults();
        }

        NotificationPreferences.PreviewMode preview;
        try {
            preview = previewMode == null
                    ? NotificationPreferences.PreviewMode.SENDER_ONLY
                    : NotificationPreferences.PreviewMode.valueOf(previewMode);
        } catch (IllegalArgumentException e) {
            if (strict) throw e;
            preview = NotificationPreferences.PreviewMode.SENDER_ONLY;
        }

        if (strictWrite && ((quietStart == null) != (quietEnd == null)
                || (quietStart != null && (quietStart < 0 || quietStart > 23 || quietEnd < 0 || quietEnd > 23)))) {
            throw new IllegalStateException("Invalid stored quiet hours");
        }
        return new NotificationPreferences(Map.copyOf(channels), preview, quietStart, quietEnd);
    }

    /** Exposed so a caller can check whether an account has ever customised anything. */
    public Optional<Instant> lastUpdated(UUID userId) {
        return Optional.ofNullable(jdbc.query(
                "SELECT updated_at FROM users_notification_setting WHERE user_id = ?",
                rs -> rs.next() ? rs.getTimestamp(1).toInstant() : null,
                userId));
    }
}
