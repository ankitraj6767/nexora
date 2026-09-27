package com.nexora.messaging.infrastructure;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * {@code messaging_message_attachment}: a message's attachments, in order.
 *
 * <p>Partitioned by {@code conversation_id} like the message table, and every query carries the conversation, so
 * each lookup stays inside one partition. {@code messaging_message.media_asset_id} is still written — with the
 * first attachment — for old clients and for the {@code messaging_message_has_content} constraint; rows written
 * before this table existed have no attachment rows and are read through that column alone.
 *
 * <p>One asset can appear in more than one message: a forward references the original's assets rather than copying
 * the bytes. That is why {@link #referencedElsewhere} exists — unsending the original must not release an asset a
 * forward still shows.
 */
@Repository
public class MessageAttachmentStore {

    private final JdbcTemplate jdbc;
    private final NamedParameterJdbcTemplate named;

    public MessageAttachmentStore(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
        this.named = new NamedParameterJdbcTemplate(jdbc);
    }

    /** Records a message's attachments in order. */
    public void insert(UUID conversationId, UUID messageId, List<UUID> assetIds) {
        for (int position = 0; position < assetIds.size(); position++) {
            jdbc.update("""
                    INSERT INTO messaging_message_attachment (conversation_id, message_id, position, media_asset_id)
                    VALUES (?, ?, ?, ?)
                    """, conversationId, messageId, (short) position, assetIds.get(position));
        }
    }

    /**
     * Gives a pre-V1032 message — one whose only attachment is in {@code messaging_message.media_asset_id} — its
     * attachment row, so {@link #referencedElsewhere} sees it. Written when such a message is forwarded: without it,
     * unsending the forward would find no other reference and release an asset the original still shows.
     * Idempotent, because two forwards of the same message may race to write it.
     */
    public void backfillLegacy(UUID conversationId, UUID messageId, UUID assetId) {
        jdbc.update("""
                INSERT INTO messaging_message_attachment (conversation_id, message_id, position, media_asset_id)
                VALUES (?, ?, 0, ?)
                ON CONFLICT DO NOTHING
                """, conversationId, messageId, assetId);
    }

    /** Ordered attachment ids for each of a page of messages in one conversation. One query. */
    public Map<UUID, List<UUID>> byMessages(UUID conversationId, Collection<UUID> messageIds) {
        if (messageIds == null || messageIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, List<UUID>> byMessage = new LinkedHashMap<>();
        named.query("""
                SELECT message_id, media_asset_id FROM messaging_message_attachment
                 WHERE conversation_id = :conversationId AND message_id IN (:ids)
                 ORDER BY message_id, position
                """, new MapSqlParameterSource()
                        .addValue("conversationId", conversationId)
                        .addValue("ids", messageIds),
                rs -> {
                    byMessage.computeIfAbsent(rs.getObject("message_id", UUID.class), id -> new ArrayList<>())
                            .add(rs.getObject("media_asset_id", UUID.class));
                });
        return byMessage;
    }

    /** Removes a message's attachment rows — part of unsending it. */
    public int deleteForMessage(UUID conversationId, UUID messageId) {
        return jdbc.update("DELETE FROM messaging_message_attachment WHERE conversation_id = ? AND message_id = ?",
                conversationId, messageId);
    }

    /**
     * Which of these assets another message (a forward) still references.
     *
     * <p>Across every partition by design — a forward lives in a different conversation. Served by
     * {@code messaging_message_attachment_asset_idx}; the asset set is one message's, at most ten.
     */
    public Set<UUID> referencedElsewhere(Collection<UUID> assetIds, UUID excludingMessageId) {
        if (assetIds == null || assetIds.isEmpty()) {
            return Set.of();
        }
        return new HashSet<>(named.queryForList("""
                SELECT DISTINCT media_asset_id FROM messaging_message_attachment
                 WHERE media_asset_id IN (:assets) AND message_id <> :excluded
                """, new MapSqlParameterSource()
                        .addValue("assets", assetIds)
                        .addValue("excluded", excludingMessageId),
                UUID.class));
    }

    /** Erasure: the attachment rows of every message this account sent. */
    public int deleteBySender(UUID senderId) {
        return jdbc.update("""
                DELETE FROM messaging_message_attachment a
                 USING messaging_message m
                 WHERE m.id = a.message_id AND m.conversation_id = a.conversation_id AND m.sender_id = ?
                """, senderId);
    }
}
