package com.nexora.moderation.domain;

import com.nexora.messaging.api.MessageCaseContext;
import com.nexora.moderation.infrastructure.ReportRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The reported private message, and a few messages around it, for the reviewer working a case opened from a
 * participant's report. {@code GET /api/v1/moderation/cases/{caseId}/messages}.
 *
 * <h2>The narrowest read in the console, and every guard is here</h2>
 * {@code MODERATION_SYSTEM.md} §11.2 and {@code RBAC_MATRIX.md} §6.4 list the conditions; the route carries the
 * permission ({@code moderation:message:read:case}, which {@code SUPER_ADMIN} never holds), a justification and a
 * fifteen-minute step-up. This method enforces the rest, each as its own refusal:
 * <ol>
 *   <li><b>The reader may read the case</b> — {@link CaseService#readable}: queue role, wellbeing opt-out.</li>
 *   <li><b>The case is about a message, from a participant's report.</b> Target type {@code MESSAGE} (or
 *       {@code CONVERSATION} with a reported anchor message), source {@code USER_REPORT}, and at least one report
 *       on it. A staff-raised case cannot be one — {@code StaffTargetResolver} refuses message targets — and any
 *       other case type is a {@code 403}, not an empty list: the refusal is about the type.</li>
 *   <li><b>The reader holds it</b> — assigned to them with an unexpired lock. Reading somebody's private
 *       messages is part of working the case, not of browsing cases.</li>
 *   <li><b>The window is fixed by configuration and the report</b> — {@link MessageContextWindow}: at most
 *       {@code nexora.moderation.message-context-window} surrounding messages (default 5), inside the evidence
 *       window's time bounds and <em>never after the latest report on the case</em>. There is no parameter
 *       through which a reviewer could widen it.</li>
 *   <li><b>Audited in this transaction</b>, with the conversation, the message id range, the count, the time
 *       bounds and the justification. A failed audit write means no messages are returned.</li>
 * </ol>
 *
 * <h2>The other participants are not named</h2>
 * In a one-to-one conversation the other participant <em>is</em> the reporter, and a reviewer must never learn who
 * reported ({@code CaseService.detail}). So only the subject's messages carry a sender id; everybody else's carry a
 * label ({@code OTHER_1}, {@code OTHER_2}, …) that is stable within one response and means nothing outside it.
 */
@Service
public class CaseMessageService {

    private static final Logger log = LoggerFactory.getLogger(CaseMessageService.class);

    private final CaseService caseService;
    private final ReportRepository reports;
    private final MessageCaseContext messages;
    private final AuditRecorder audit;
    private final Clock clock;
    private final MessageContextWindow window;

    public CaseMessageService(CaseService caseService,
                              ReportRepository reports,
                              MessageCaseContext messages,
                              AuditRecorder audit,
                              Clock clock,
                              @Value("${nexora.moderation.message-context-window:5}") int configuredWindow) {
        this.caseService = caseService;
        this.reports = reports;
        this.messages = messages;
        this.audit = audit;
        this.clock = clock;
        this.window = MessageContextWindow.of(configuredWindow);
    }

    /** The configured window, after clamping. */
    public MessageContextWindow window() {
        return window;
    }

    /**
     * @throws NexoraException {@code FORBIDDEN} for a case that is not a participant's report on a message,
     *         {@code CASE_NOT_ASSIGNED} when the caller does not hold the case, {@code MESSAGE_NOT_FOUND} when the
     *         reported message no longer exists at all; the case read's refusals otherwise
     */
    @Transactional
    public CaseMessages read(NexoraPrincipal reviewer, UUID caseId, String justification) {
        CaseEntity moderationCase = caseService.readable(reviewer, caseId);
        Instant now = clock.instant();

        String type = moderationCase.getTargetType();
        boolean messageCase = "MESSAGE".equals(type) || "CONVERSATION".equals(type);
        if (!messageCase || moderationCase.getSourceType() != CaseEntity.SourceType.USER_REPORT) {
            throw new NexoraException(ErrorCode.FORBIDDEN,
                    "Messages are only shown on a case opened from a participant's report of a message.");
        }
        if (!reviewer.userId().equals(moderationCase.getAssigneeId()) || moderationCase.getLockExpiresAt() == null
                || moderationCase.isLockExpired(now)) {
            throw NexoraException.forbidden(ErrorCode.CASE_NOT_ASSIGNED);
        }

        List<ReportEntity> caseReports = reports.findByCase(caseId);
        caseService.requireReportCategoriesVisible(reviewer, caseReports);
        Instant reportedAt = caseReports.stream().map(ReportEntity::getCreatedAt).max(Instant::compareTo)
                .orElseThrow(() -> new NexoraException(ErrorCode.FORBIDDEN,
                        "Messages are only shown on a case opened from a participant's report of a message."));
        UUID anchor = "MESSAGE".equals(type) ? moderationCase.getTargetId() : caseReports.stream()
                .map(ReportEntity::getAnchorMessageId).filter(java.util.Objects::nonNull).reduce((a, b) -> b)
                .orElseThrow(() -> new NexoraException(ErrorCode.FORBIDDEN,
                        "This conversation report names no message, so there is nothing to anchor a window on."));

        MessageCaseContext.ReportedWindow found = messages
                .aroundReported(anchor, window.before(), window.after(), reportedAt)
                // A CONVERSATION case's anchor must be in that conversation; anything else is not this case's.
                .filter(w -> !"CONVERSATION".equals(type) || w.conversationId().equals(moderationCase.getTargetId()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.MESSAGE_NOT_FOUND));

        List<CaseMessage> shown = label(found.messages(), moderationCase.getSubjectUserId());

        Map<String, Object> after = new LinkedHashMap<>();
        after.put("caseId", caseId.toString());
        after.put("conversationId", found.conversationId().toString());
        after.put("anchorMessageId", anchor.toString());
        if (!shown.isEmpty()) {
            after.put("firstMessageId", shown.getFirst().messageId().toString());
            after.put("lastMessageId", shown.getLast().messageId().toString());
        }
        after.put("messageCount", shown.size());
        after.put("windowFrom", found.windowFrom().toString());
        after.put("windowTo", found.windowTo().toString());
        after.put("configuredWindow", window.total());
        audit.record(new AuditRecorder.Entry(reviewer, "moderation.case.messages.read", "MESSAGE", anchor,
                moderationCase.getSubjectUserId(), justification, Map.of(), after, List.of("body", "kind", "sentAt")));

        log.info("Case {} message context read by {}: {} message(s), window {}+{}", caseId, reviewer.userId(),
                shown.size(), window.before(), window.after());

        return new CaseMessages(caseId, found.group(), window.before(), window.after(), found.windowFrom(),
                found.windowTo(), reportedAt, shown, now);
    }

    /**
     * Replaces every sender who is not the subject with a per-response label. Package-private for the test that
     * pins it, because a regression here is a reporter's identity on a reviewer's screen.
     */
    static List<CaseMessage> label(List<MessageCaseContext.CaseMessage> raw, UUID subjectId) {
        Map<UUID, String> labels = new LinkedHashMap<>();
        List<CaseMessage> out = new ArrayList<>(raw.size());
        for (MessageCaseContext.CaseMessage message : raw) {
            boolean bySubject = subjectId != null && subjectId.equals(message.senderId());
            String label = bySubject ? "SUBJECT"
                    : labels.computeIfAbsent(message.senderId() == null ? new UUID(0, 0) : message.senderId(),
                            ignored -> "OTHER_" + (labels.size() + 1));
            out.add(new CaseMessage(message.messageId(), bySubject ? message.senderId() : null, label, bySubject,
                    message.kind(), message.body(), message.anchor(), message.unsent(), message.sentAt(),
                    message.editedAt()));
        }
        return List.copyOf(out);
    }

    // ------------------------------------------------------------------ types

    /**
     * @param senderId  the subject's id on the subject's messages; null on everybody else's (see the class comment)
     * @param sender    {@code SUBJECT}, or {@code OTHER_n} numbered in order of first appearance in this response
     * @param body      null when the message was unsent or carries no text
     * @param reported  this is the message the case is about
     */
    public record CaseMessage(UUID messageId, UUID senderId, String sender, boolean bySubject, String kind,
                              String body, boolean reported, boolean unsent, Instant sentAt, Instant editedAt) {
        /** Never prints the body. */
        @Override
        public String toString() {
            return "CaseMessage[%s, sender=%s, reported=%s]".formatted(messageId, sender, reported);
        }
    }

    /**
     * @param group      a group conversation: {@code OTHER_n} senders may be bystanders who reported nothing
     * @param before     how many messages before the reported one the configuration allows
     * @param after      how many after
     * @param windowFrom the earliest a shown message could have been sent
     * @param windowTo   the latest — never after {@code reportedAt}
     * @param reportedAt the latest report on the case
     */
    public record CaseMessages(UUID caseId, boolean group, int before, int after, Instant windowFrom,
                               Instant windowTo, Instant reportedAt, List<CaseMessage> messages, Instant readAt) {
        public CaseMessages {
            messages = messages == null ? List.of() : List.copyOf(messages);
        }

        @Override
        public String toString() {
            return "CaseMessages[%s, %d message(s)]".formatted(caseId, messages.size());
        }
    }
}
