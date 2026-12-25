package com.nexora.messaging.infrastructure;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountExport;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The subject's own conversation history, including received messages, bounded by the membership interval
 * we actually retain. Export is not a second (wider) conversation read API.
 */
@Component
public class MessagingAccountExport implements AccountExport {

    private static final List<String> CONVERSATION_DISCLOSURES = List.of(
            "id", "type", "title", "created_by", "created_at");
    private static final List<String> CONVERSATION_COLUMNS = List.of(
            "id", "type", "title", "created_by", "last_message_at", "message_count", "created_at");

    private static final List<String> PARTICIPANT_COLUMNS = List.of(
            "conversation_id", "role", "joined_at", "left_at", "last_read_at", "muted_until",
            "notification_level");

    private static final List<String> MESSAGE_DISCLOSURES = List.of(
            "id", "conversation_id", "sender_id", "kind", "body", "reply_to_message_id",
            "media_asset_id", "created_at", "edited_at", "deleted_at", "deleted_scope", "reaction_count");
    private static final List<String> MESSAGE_COLUMNS = List.of(
            "id", "conversation_id", "sender_id", "kind", "body", "reply_to_message_id",
            "forwarded_from_message_id", "forwarded", "media_asset_id", "created_at", "edited_at",
            "deleted_at", "deleted_scope", "reaction_count");

    /**
     * Do not export the conversation-wide counter or newest activity: either can include before-join or
     * after-leave rows invisible to this subject. Count exactly the retained visible interval instead.
     * A former member's current group title may also have changed after the departure.
     */
    private static final String CONVERSATIONS_SQL = """
            SELECT c.id, c.type, CASE WHEN p.left_at IS NULL THEN c.title END AS title,
                   CASE WHEN c.created_by = p.user_id THEN c.created_by END AS created_by,
                   history.last_message_at, history.message_count, c.created_at
            FROM messaging_participant p
            JOIN messaging_conversation c ON c.id = p.conversation_id
            LEFT JOIN LATERAL (
                SELECT MAX(m.created_at) AS last_message_at, COUNT(*) AS message_count
                FROM messaging_message m
                WHERE m.conversation_id = p.conversation_id
                  AND m.created_at >= p.joined_at
                  AND (p.left_at IS NULL OR m.created_at < p.left_at)
                  AND NOT EXISTS (
                      SELECT 1 FROM messaging_message_hidden h
                      WHERE h.conversation_id = m.conversation_id AND h.message_id = m.id
                        AND h.user_id = p.user_id
                  )
            ) history ON true
            WHERE p.user_id = ?
            ORDER BY c.created_at
            """;

    /**
     * Membership is inclusive of join and exclusive of leave. Rejoin resets joined_at in the membership
     * table, so it does not restore an older interval. An edit after departure cannot be reconstructed from
     * the original version; withhold its current content rather than expose something the subject never read.
     * Reply targets require the same interval and exact hidden-marker check. Keep the legacy forwarded source
     * field null and provide only a flag, as the actual message view does. Withdrawal clears content even
     * if remnants of its old attachment records still exist.
     */
    private static final String MESSAGE_HISTORY_SQL = """
            SELECT m.id, m.conversation_id, m.sender_id,
                   CASE WHEN content.available THEN m.kind ELSE 'TEXT' END AS kind,
                   CASE WHEN content.available THEN m.body END AS body,
                   CASE WHEN content.available AND EXISTS (
                       SELECT 1 FROM messaging_message target
                       WHERE target.conversation_id = m.conversation_id AND target.id = m.reply_to_message_id
                         AND target.created_at >= p.joined_at
                         AND (p.left_at IS NULL OR target.created_at < p.left_at)
                         AND NOT EXISTS (
                             SELECT 1 FROM messaging_message_hidden hidden_target
                             WHERE hidden_target.conversation_id = target.conversation_id
                               AND hidden_target.message_id = target.id AND hidden_target.user_id = p.user_id
                         )
                   ) THEN m.reply_to_message_id END AS reply_to_message_id,
                   NULL::uuid AS forwarded_from_message_id,
                   (content.available AND m.forwarded_from_message_id IS NOT NULL) AS forwarded,
                   CASE WHEN content.available THEN m.media_asset_id END AS media_asset_id,
                   m.created_at,
                   CASE WHEN p.left_at IS NULL OR m.edited_at < p.left_at THEN m.edited_at END AS edited_at,
                   CASE WHEN p.left_at IS NULL OR m.deleted_at < p.left_at THEN m.deleted_at END AS deleted_at,
                   CASE WHEN p.left_at IS NULL OR m.deleted_at < p.left_at THEN m.deleted_scope END AS deleted_scope,
                   CASE WHEN content.available AND p.left_at IS NULL THEN m.reaction_count END AS reaction_count
            FROM messaging_message m
            JOIN messaging_participant p ON p.conversation_id = m.conversation_id
            CROSS JOIN LATERAL (
                SELECT COALESCE(NOT (m.deleted_at IS NOT NULL AND m.deleted_scope = 'EVERYONE')
                     AND (p.left_at IS NULL OR m.edited_at IS NULL OR m.edited_at < p.left_at), false)
                     AS available
            ) content
            LEFT JOIN messaging_message_hidden h
                   ON h.conversation_id = m.conversation_id
                  AND h.message_id = m.id
                  AND h.user_id = p.user_id
            WHERE p.user_id = ?
              AND m.created_at >= p.joined_at
              AND (p.left_at IS NULL OR m.created_at < p.left_at)
              AND h.message_id IS NULL
            ORDER BY m.created_at
            """;

    private static final List<String> ATTACHMENT_COLUMNS = List.of(
            "message_id", "conversation_id", "position", "media_asset_id");

    /** Only attachments on messages whose content is disclosed above. */
    private static final String ATTACHMENT_SQL = """
            SELECT a.message_id, a.conversation_id, a.position, a.media_asset_id
            FROM messaging_message_attachment a
            JOIN messaging_message m ON m.id = a.message_id AND m.conversation_id = a.conversation_id
            JOIN messaging_participant p ON p.conversation_id = m.conversation_id
            LEFT JOIN messaging_message_hidden h
                   ON h.conversation_id = m.conversation_id
                  AND h.message_id = m.id
                  AND h.user_id = p.user_id
            WHERE p.user_id = ?
              AND m.created_at >= p.joined_at
              AND (p.left_at IS NULL OR m.created_at < p.left_at)
              AND h.message_id IS NULL
              AND NOT (m.deleted_at IS NOT NULL AND m.deleted_scope = 'EVERYONE')
              AND (p.left_at IS NULL OR m.edited_at IS NULL OR m.edited_at < p.left_at)
            ORDER BY m.created_at, a.position
            """;

    private static final List<String> REQUEST_COLUMNS = List.of(
            "id", "conversation_id", "requester_id", "recipient_id", "state", "created_at", "decided_at");

    /** A recipient can see their own decision; the sender cannot learn a silent decline from the export. */
    private static final String REQUEST_SQL = """
            SELECT id, conversation_id, requester_id, recipient_id,
                   CASE WHEN recipient_id = ? THEN state END AS state, created_at,
                   CASE WHEN recipient_id = ? THEN decided_at END AS decided_at
            FROM messaging_request
            WHERE requester_id = ? OR recipient_id = ?
            ORDER BY created_at
            """;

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
        // The output's last_message_at/message_count are derived from the subject's interval, not conversation
        // globals. forwarded is a flag, while the legacy source identifier is a constant null.
        return Map.of(
                "messaging_conversation", CONVERSATION_DISCLOSURES,
                "messaging_participant", PARTICIPANT_COLUMNS,
                "messaging_message", MESSAGE_DISCLOSURES,
                "messaging_message_attachment", ATTACHMENT_COLUMNS,
                "messaging_request", REQUEST_COLUMNS);
    }

    @Override
    public void export(UUID userId, Sink sink) {
        Dataset conversations = sink.dataset("messaging_conversations",
                "Your conversations",
                "Conversations you are or were a member of. Activity time and message count describe only your "
                        + "retained visible interval, and a current title is included only for active memberships.");
        exporter.exportQuery(CONVERSATIONS_SQL, CONVERSATION_COLUMNS, new Object[]{userId}, conversations::row);

        Dataset membership = sink.dataset("messaging_your_membership",
                "Your conversation memberships",
                "The conversations you belong or belonged to, when you joined or left, your role, last read date, "
                        + "and your per-conversation notification setting.");
        exporter.exportBy("messaging_participant", PARTICIPANT_COLUMNS, "user_id", userId,
                "joined_at", membership::row);

        Dataset messages = sink.dataset("messaging_messages", "Your message history",
                "Messages sent or received in each retained membership interval, oldest first, excluding your own "
                        + "hidden messages. Unavailable or withdrawn content is blank. Reply IDs refer only to "
                        + "messages inside your visible history; forwarded indicates forwarding but not its source.");
        exporter.exportQuery(MESSAGE_HISTORY_SQL, MESSAGE_COLUMNS, new Object[]{userId}, messages::row);

        Dataset attachmentRows = sink.dataset("messaging_message_attachments",
                "Attachments in your message history",
                "Which media each disclosed message carried, in the order shown. Hidden, withdrawn and "
                        + "out-of-interval messages have no exported attachments.");
        exporter.exportQuery(ATTACHMENT_SQL, ATTACHMENT_COLUMNS, new Object[]{userId}, attachmentRows::row);

        Dataset requests = sink.dataset("messaging_message_requests", "Message requests",
                "First-contact requests you sent or received. Only requests addressed to you show your decision "
                        + "and its date; the recipient's silent response to a request you sent is not exposed.");
        exporter.exportQuery(REQUEST_SQL, REQUEST_COLUMNS,
                new Object[]{userId, userId, userId, userId}, requests::row);

        sink.omit("Messages outside your retained membership interval",
                "Group history starts when you joined and ends when you left. Rejoining starts a new history "
                        + "boundary; the archive cannot restore earlier intervals that the app no longer retains for you.");
        sink.omit("Content edits and activity after your departure",
                "An original text version is not retained when a message is edited. Later edits, withdrawal timing, "
                        + "current reaction counts and group title changes are not used to reconstruct previous history.");
        sink.omit("Hidden reply targets and forwarding sources",
                "A reply cannot reveal a different conversation, hidden message or earlier/later membership history. "
                        + "A forwarded message reveals only that it was forwarded, not its source.");
        sink.omit("The other person's decision on requests you sent",
                "A decline is silent and the recipient's response is their decision, not a record about you.");
        sink.omit("Who has read your messages",
                "Read receipts are another person's activity, and the product exchanges them reciprocally rather than "
                        + "collecting them into a list about you.");
        sink.omit("Other participants' profiles, settings or contact details",
                "A conversation names the people in it. What those accounts are like is their data, and this archive "
                        + "is about you.");
    }
}
