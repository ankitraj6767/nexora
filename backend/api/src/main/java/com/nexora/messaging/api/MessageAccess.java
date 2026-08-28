package com.nexora.messaging.api;

import com.nexora.platform.security.NexoraPrincipal;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * What other modules may know about messages.
 *
 * <p>Two consumers, with deliberately different shapes. {@code moderation} needs to resolve a reported
 * message through the reporter's own membership, and — separately, and only via a report — to read a fixed
 * window of conversation content as evidence. Nothing else may reach message content at all.
 *
 * <h2>There is no method here that returns a body to an ordinary caller</h2>
 * {@link #resolveForReader} returns facts about a message and not its text. That is the whole reason the port
 * is shaped this way: {@code notifications} renders "Ankit sent you a message" and must not be able to render
 * the message, {@code search} does not index conversations, and {@code feed} has no business here. A port that
 * returned the body would be used to return the body.
 *
 * <p>Nexora does <b>not</b> implement end-to-end encryption. Message bodies are readable by anyone with
 * database access, and this port is the narrow application-level path, not a cryptographic one. See
 * {@code docs/security/PRIVACY_MODEL.md#messaging}. No comment here may imply otherwise.
 */
public interface MessageAccess {

    /**
     * Resolves a message for somebody who claims to be able to see it.
     *
     * <p>Applies the full membership check. A message in a conversation the actor is not an active participant
     * of is indistinguishable from one that does not exist, which is what stops the report endpoint — or any
     * future caller — from being used to probe for conversations.
     *
     * <p>Costs 16 index probes rather than one, because {@code messaging_message} is partitioned by
     * {@code conversation_id} and this is a lookup by {@code id} alone: no partition can be pruned, so every
     * partition's primary-key index is probed on its leading column. That is fine for the report path, which
     * is human-initiated and rare. <b>Do not call this on a read path that renders a list</b> — use a
     * conversation-scoped query instead.
     *
     * @return empty when the message is absent, deleted for everyone, or in a conversation the actor is not
     *         an active member of
     */
    Optional<MessageFacts> resolveForReader(NexoraPrincipal actor, UUID messageId);

    /**
     * The evidence attached to a conversation report.
     *
     * <h2>Why this takes a report id and not a window</h2>
     * The window is computed once, at report time, and stored on {@code messaging_conversation_report}. This
     * method reads it back from that row. A reviewer therefore <em>cannot</em> widen it, because there is no
     * parameter through which to widen it — the control is structural rather than a rule somebody has to
     * remember. An earlier shape of this method took {@code (conversationId, from, to, cap)}, which made
     * "read this whole conversation" a matter of passing different arguments.
     *
     * <p>Messages sent <b>after</b> the report are never included, because {@code evidence_to} is capped at
     * the report timestamp when the row is written. A conversation report is not a wiretap.
     *
     * <p>The caller must hold {@code moderation:message:read:case} and must be working the case the report is
     * attached to. This port cannot verify either — permissions live on the endpoint — so the endpoint that
     * reaches this is the one place in the codebase where that pairing has to be got right, and it is audited.
     *
     * @return the messages inside the stored window, oldest first, bounded by the stored cap. Empty when the
     *         report does not exist, so a guessed report id yields nothing rather than an error that confirms
     *         the guess was wrong
     */
    List<EvidenceMessage> evidenceFor(UUID conversationReportId);

    /**
     * Opens the evidence window for a reported message, and fixes it.
     *
     * <p>Called by {@code moderation} once a report on a {@code MESSAGE} target has been accepted, so that the case
     * has something for a reviewer to look at. Computing the window at this moment is what makes it a snapshot: the
     * bounds are derived from the reported message's own timestamp and clamped to the report time, so nothing sent
     * afterwards is ever included.
     *
     * <p>Idempotent per reporter per conversation. A second report of another message in the same conversation by
     * the same person returns the existing window rather than opening a new one — otherwise somebody being harassed,
     * who reports repeatedly, would widen staff access to their conversation once per tap.
     *
     * @param reporter  must be an active participant; the window is not opened otherwise
     * @param messageId the reported message, used as the anchor
     * @return the evidence record's id to store on the case, or empty when the reporter cannot see the message
     */
    Optional<UUID> openEvidenceWindow(NexoraPrincipal reporter, UUID messageId, String reason,
                                      String detail);

    /**
     * Facts about a message, without its content.
     *
     * @param senderId who wrote it — the account a report is really about
     * @param group    whether the conversation has more than two participants. Changes how a report is
     *                 triaged: harassment in a group has bystanders, and a one-to-one does not
     */
    record MessageFacts(
            UUID messageId,
            UUID conversationId,
            UUID senderId,
            String kind,
            boolean group,
            Instant sentAt
    ) {
    }

    /**
     * One message inside a report's fixed evidence window.
     *
     * <p>This record does carry a body, and it is the only one in the codebase that does. It exists solely to
     * be rendered in a moderation case by a reviewer who holds {@code moderation:message:read:case}.
     *
     * @param body         the text as stored, or null for a media-only message. A message unsent after the
     *                     report was filed still appears — the evidence window is a snapshot of what was
     *                     reported, and letting the reported party erase it by unsending would make reporting
     *                     harassment useless
     * @param bySubject    whether this message is from the account being reported, so the reviewer can see
     *                     which side of the exchange is which without being shown handles inline
     */
    record EvidenceMessage(
            UUID messageId,
            UUID senderId,
            boolean bySubject,
            String kind,
            String body,
            boolean unsentAfterReport,
            Instant sentAt
    ) {
        /** Never prints the body: this record reaches log lines through ordinary object printing. */
        @Override
        public String toString() {
            return "EvidenceMessage[messageId=%s, senderId=%s, kind=%s, bodyLength=%d]"
                    .formatted(messageId, senderId, kind, body == null ? 0 : body.length());
        }
    }
}
