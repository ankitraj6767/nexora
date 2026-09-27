package com.nexora.messaging.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Exports the conversations the account is in and the messages it sent.
 *
 * <h2>The whole conversation, bounded by exactly what the product would show</h2>
 * {@code PRIVACY_MODEL.md} §7 decides this, and it decides it the less obvious way: the export includes messages
 * others sent to the account, because those messages are part of the requester's own conversation history and the
 * requester can already read them in the product.
 *
 * <p>The alternative — only messages the account sent — is defensible and was the first implementation here. It was
 * changed because the document is the product policy and this is a product decision, not an engineering one. The
 * document's reasoning holds: withholding one side of a conversation the person can read on screen produces an
 * archive that is confusing rather than safer.
 *
 * <p>What makes it safe is the bound, and the bound is the important part of this class. History is restricted to
 * messages sent <b>at or after the account's {@code joined_at}</b> for that conversation — the same rule
 * {@code MessageService}'s history endpoint enforces. Without it, an export would disclose a group's entire back
 * catalogue to somebody added to it yesterday, which is strictly more than the product shows and is the exact
 * failure the messaging module already has a defence against. An export that discloses more than the read path is
 * a privacy bug wearing a compliance badge.
 *
 * <h2>Why the query is hand-written</h2>
 * That {@code joined_at} bound is a join between {@code messaging_message} and {@code messaging_participant}, which
 * no generic helper on {@code TableExporter} expresses. It also gives partition pruning for free:
 * {@code messaging_message} is partitioned {@code HASH(conversation_id)} sixteen ways, and driving from the
 * membership rows lets the planner touch only the partitions that can hold the account's conversations, instead of
 * scanning all sixteen of one of the largest tables in the schema.
 *
 * <h2>Unsent messages come back empty, and that is correct</h2>
 * "Delete for everyone" clears the body (V1017 exists so it can). Those rows are exported with a null body and a
 * {@code deleted_at} date rather than filtered out, because the person deleted the content and not the fact — and an
 * archive that silently dropped them would be quietly asserting we keep no record of a message having existed.
 */
@Component
public class MessagingAccountExport implements AccountExport {

    private static final List<String> CONVERSATION_COLUMNS = List.of(
            "id", "type", "title", "created_by", "last_message_at", "message_count", "created_at");

    private static final List<String> PARTICIPANT_COLUMNS = List.of(
            "conversation_id", "role", "joined_at", "left_at", "last_read_at", "muted_until",
            "notification_level");

    private static final List<String> MESSAGE_COLUMNS = List.of(
            "id", "conversation_id", "sender_id", "kind", "body", "reply_to_message_id",
            "forwarded_from_message_id", "media_asset_id", "created_at", "edited_at",
            "deleted_at", "deleted_scope", "reaction_count");

    /**
     * Every message in the account's conversations, from the point it joined each one.
     *
     * <p>A compile-time constant, which is the condition {@code TableExporter#exportQuery} attaches to accepting a
     * hand-written query. The two binds are both the account id.
     *
     * <p>Three predicates, each load-bearing:
     *
     * <ul>
     *   <li>{@code p.user_id = ?} drives from the membership rows, so only conversations the account belongs to are
     *       considered — and the planner can prune {@code messaging_message}'s hash partitions.</li>
     *   <li>{@code m.created_at >= p.joined_at} is the disclosure bound. It is what stops an export from handing
     *       somebody a group's history from before they were added, which the product itself refuses to show.</li>
     *   <li>{@code h.message_id IS NULL} excludes messages the account chose to delete for itself. "Delete for me"
     *       is a request to stop seeing something; an export that returned it would quietly overrule that.</li>
     * </ul>
     */
    private static final String MESSAGE_HISTORY_SQL = """
            SELECT m.id, m.conversation_id, m.sender_id, m.kind, m.body, m.reply_to_message_id,
                   m.forwarded_from_message_id, m.media_asset_id, m.created_at, m.edited_at,
                   m.deleted_at, m.deleted_scope, m.reaction_count
            FROM messaging_message m
            JOIN messaging_participant p ON p.conversation_id = m.conversation_id
            LEFT JOIN messaging_message_hidden h
                   ON h.conversation_id = m.conversation_id
                  AND h.message_id = m.id
                  AND h.user_id = ?
            WHERE p.user_id = ?
              AND m.created_at >= p.joined_at
              AND h.message_id IS NULL
            ORDER BY m.created_at
            """;

    private static final List<String> ATTACHMENT_COLUMNS = List.of(
            "message_id", "conversation_id", "position", "media_asset_id");

    /**
     * Attachments on the messages in the history above — the same visibility predicate, so the archive never lists
     * an attachment on a message the history withholds.
     */
    private static final String ATTACHMENT_SQL = """
            SELECT a.message_id, a.conversation_id, a.position, a.media_asset_id
            FROM messaging_message_attachment a
            JOIN messaging_message m ON m.id = a.message_id AND m.conversation_id = a.conversation_id
            JOIN messaging_participant p ON p.conversation_id = m.conversation_id
            LEFT JOIN messaging_message_hidden h
                   ON h.conversation_id = m.conversation_id
                  AND h.message_id = m.id
                  AND h.user_id = ?
            WHERE p.user_id = ?
              AND m.created_at >= p.joined_at
              AND h.message_id IS NULL
            ORDER BY m.created_at, a.position
            """;

    private static final List<String> REQUEST_COLUMNS = List.of(
            "id", "conversation_id", "requester_id", "recipient_id", "state", "created_at", "decided_at");

    private final TableExporter exporter;

    public MessagingAccountExport(TableExporter exporter) {
        this.exporter = exporter;
    }

    @Override
    public String participantName() {
        return "messaging";
    }

    @Override
    public int order() {
        return ORDER_MESSAGES;
    }

    @Override
    public Map<String, List<String>> disclosedColumns() {
        return Map.of(
                "messaging_conversation", CONVERSATION_COLUMNS,
                "messaging_participant", PARTICIPANT_COLUMNS,
                "messaging_message", MESSAGE_COLUMNS,
                "messaging_message_attachment", ATTACHMENT_COLUMNS,
                "messaging_request", REQUEST_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset conversations = sink.dataset("messaging_conversations",
                "Your conversations",
                "Every conversation you are or were a member of: whether it is direct or a group, its "
                        + "title if it has one, and when it was last active.");
        exporter.exportByParent("messaging_conversation", CONVERSATION_COLUMNS, "id",
                "messaging_participant", "conversation_id", "user_id", userId, "created_at",
                conversations::row);

        Dataset membership = sink.dataset("messaging_your_membership",
                "Your place in each conversation",
                "When you joined, whether you left, your role in a group, how far you have read, and "
                        + "your per-conversation notification setting.");
        exporter.exportBy("messaging_participant", PARTICIPANT_COLUMNS, "user_id", userId,
                "joined_at", membership::row);

        Dataset messages = sink.dataset("messaging_messages",
                "Your message history",
                "Every message in your conversations from the point you joined each one, oldest first. "
                        + "sender_id says who wrote it — your own id for the ones you sent. A row with no "
                        + "body and a deleted_at date was unsent: we keep that it existed, not what it "
                        + "said. Messages you deleted for yourself are not here.");
        exporter.exportQuery(MESSAGE_HISTORY_SQL, MESSAGE_COLUMNS,
                new Object[]{userId, userId}, messages::row);

        Dataset attachmentRows = sink.dataset("messaging_message_attachments",
                "Attachments in your message history",
                "Which media each message above carried, in the order it was shown. The media ids match the "
                        + "media list; a message with one attachment also names it in media_asset_id.");
        exporter.exportQuery(ATTACHMENT_SQL, ATTACHMENT_COLUMNS, new Object[]{userId, userId},
                attachmentRows::row);

        Dataset requests = sink.dataset("messaging_message_requests",
                "Message requests",
                "First-contact requests you sent or received, and whether each was accepted or "
                        + "declined.");
        exporter.exportByAny("messaging_request", REQUEST_COLUMNS,
                List.of("requester_id", "recipient_id"), userId, "created_at", requests::row);

        sink.omit("Anything sent to a group before you joined it",
                "Your history starts where you do. Adding somebody to a group does not give them its "
                        + "back catalogue in the app, and an export must not be a way around that.");
        sink.omit("Who has read your messages",
                "Read receipts are another person's activity, and the product exchanges them "
                        + "reciprocally rather than collecting them into a list about you.");
        sink.omit("Other participants' profiles, settings or contact details",
                "A conversation names the people in it. What those accounts are like is their data, and "
                        + "this archive is about you.");
    }
}
