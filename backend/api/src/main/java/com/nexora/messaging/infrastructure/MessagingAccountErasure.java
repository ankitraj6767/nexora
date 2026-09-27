package com.nexora.messaging.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Erases the account's messages, memberships, receipts and requests.
 *
 * <h2>Messages the account <em>received</em> are not touched</h2>
 * Only messages it sent are removed. A conversation is two people's shared record, and the other participant's
 * copy of what they wrote is theirs — erasing it would be deleting somebody else's data on a third party's
 * instruction. This is the same rule {@code comments} applies to replies under an erased comment.
 *
 * <p>The consequence, stated plainly because it reaches the account holder through the retention list: the other
 * side of every conversation keeps their own messages, and the erased account's messages become tombstones in
 * their thread. That is what "delete my account" can honestly mean in a two-party conversation.
 *
 * <h2>The conversation row itself survives</h2>
 * {@code messaging_conversation} has no user column that this participant owns — {@code created_by} names the
 * creator, and nulling it would break the group-succession logic for a group that outlives its creator. The
 * membership row is what grants access, and that is deleted, so an erased account is no longer a participant of
 * anything. A direct conversation left with one participant is unreachable by the survivor's inbox query
 * (which requires their own active membership, still present) and renders with a deleted counterpart.
 *
 * <h2>Idempotent, and it has to be</h2>
 * The deletion saga re-runs every participant from the start after a crash, with no per-participant progress
 * table. Every statement here is a delete by a user-shaped column, so a second pass removes zero rows and costs
 * one index probe per table.
 */
@Component
public class MessagingAccountErasure implements AccountErasure {

    private static final Logger log = LoggerFactory.getLogger(MessagingAccountErasure.class);

    private final TableEraser eraser;
    private final ReceiptStore receipts;
    private final HiddenMessageStore hidden;

    private final MessageAttachmentStore attachments;

    public MessagingAccountErasure(TableEraser eraser, ReceiptStore receipts,
                                   HiddenMessageStore hidden, MessageAttachmentStore attachments) {
        this.attachments = attachments;
        this.eraser = eraser;
        this.receipts = receipts;
        this.hidden = hidden;
    }

    @Override
    public String participantName() {
        return "messaging";
    }

    @Override
    public int order() {
        return ORDER_CONTENT;
    }

    @Override
    public Set<String> tablesCovered() {
        return Set.of(
                "messaging_message",
                "messaging_message_attachment",
                "messaging_message_hidden",
                "messaging_participant",
                "messaging_receipt",
                "messaging_request",
                "messaging_conversation_report");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;

        // Messages the account sent. No cascade reaches these: messaging_message is partitioned and carries no
        // foreign key to anything, which is the same situation NotificationAccountErasure documents.
        // Attachment rows first, while the messages that identify them as this account's still exist.
        removed += attachments.deleteBySender(userId);
        removed += eraser.eraseBy("messaging_message", "sender_id", userId);

        // Per-user hiding and receipts, both keyed by user.
        removed += hidden.deleteByUser(userId);
        removed += receipts.deleteByUser(userId);

        // Membership last among the access-granting rows, so the deletes above cannot be interrupted in a state
        // where the account has no membership but still has messages attributable through it.
        removed += eraser.eraseBy("messaging_participant", "user_id", userId);

        // Requests in both directions. A pending request from an erased account must not sit in somebody's queue.
        removed += eraser.eraseBy("messaging_request", "requester_id", userId);
        removed += eraser.eraseBy("messaging_request", "recipient_id", userId);

        // Reports the account filed. Reports naming it as the subject are retained by the moderation participant
        // under its own appeal-window rules; this only removes its own reporter rows.
        removed += eraser.eraseBy("messaging_conversation_report", "reporter_id", userId);

        log.info("Messaging erasure removed {} row(s) for {}", removed, userId);

        return Result.of(removed, java.util.List.of(new Retention(
                "Messages other people sent you, in conversations you shared",
                "They are the other person's words and their copy of the conversation. We remove the messages "
                        + "you sent; we cannot delete somebody else's messages on your behalf.",
                null)));
    }
}
