package com.nexora.moderation.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.messaging.api.MessageCaseContext;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.moderation.infrastructure.ReportRepository;
import com.nexora.moderation.infrastructure.StrikeRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The case-bound private-message read: its window bounds, and each guard refusing on its own.
 */
@DisplayName("case message context")
class CaseMessageServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");
    private static final UUID REVIEWER = Uuid7.generate();
    private static final UUID SUBJECT = Uuid7.generate();
    private static final UUID REPORTER = Uuid7.generate();
    private static final UUID CONVERSATION = Uuid7.generate();
    private static final String JUSTIFICATION = "Reviewing the reported message on this harassment case.";

    private final CaseRepository cases = Mockito.mock(CaseRepository.class);
    private final ReportRepository reports = Mockito.mock(ReportRepository.class);
    private final MessageCaseContext context = Mockito.mock(MessageCaseContext.class);
    private final AuditRecorder audit = Mockito.mock(AuditRecorder.class);
    private final CaseService.WellbeingOptOutRepositoryPort optOuts =
            Mockito.mock(CaseService.WellbeingOptOutRepositoryPort.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    private final CaseService caseService = new CaseService(cases, reports, Mockito.mock(DecisionRepository.class),
            Mockito.mock(StrikeRepository.class), optOuts, Mockito.mock(AccountDirectory.class),
            Mockito.mock(com.nexora.moderation.infrastructure.ModerationQueryStore.class), audit, clock);

    @BeforeEach
    void setUp() {
        when(optOuts.activeCategoriesFor(any(), any())).thenReturn(Set.of());
    }

    @Nested
    @DisplayName("the window is configuration, bounded")
    class Window {

        @ParameterizedTest(name = "configured {0} -> {1} before, {2} after")
        @CsvSource({
                "5, 3, 2",
                "0, 0, 0",
                "-3, 0, 0",
                "1, 1, 0",
                "2, 1, 1",
                "9, 5, 4",
                "10, 5, 5",
                "250, 5, 5"
        })
        void bounds(int configured, int before, int after) {
            MessageContextWindow window = MessageContextWindow.of(configured);
            assertThat(window.before()).isEqualTo(before);
            assertThat(window.after()).isEqualTo(after);
            assertThat(window.total()).isEqualTo(before + after);
            assertThat(window.before()).isLessThanOrEqualTo(MessageCaseContext.MAX_WINDOW);
            assertThat(window.after()).isLessThanOrEqualTo(MessageCaseContext.MAX_WINDOW);
            assertThat(window.total()).isLessThanOrEqualTo(MessageContextWindow.MAX_TOTAL);
        }

        @Test
        @DisplayName("the default is five surrounding messages")
        void defaultIsFive() {
            assertThat(service(MessageContextWindow.DEFAULT).window())
                    .isEqualTo(new MessageContextWindow(5, 3, 2));
        }

        @Test
        @DisplayName("the port is asked for the configured split and capped at the latest report time")
        void passesBoundsToThePort() {
            CaseEntity messageCase = claimedMessageCase();
            Instant firstReport = NOW.minus(Duration.ofHours(3));
            Instant latestReport = NOW.minus(Duration.ofHours(1));
            when(reports.findByCase(messageCase.getId())).thenReturn(List.of(
                    report(messageCase, firstReport), report(messageCase, latestReport)));
            when(context.aroundReported(any(), anyInt(), anyInt(), any())).thenReturn(Optional.of(window(
                    message(SUBJECT, true), message(REPORTER, false))));

            service(7).read(reviewer(), messageCase.getId(), JUSTIFICATION);

            verify(context).aroundReported(eq(messageCase.getTargetId()), eq(4), eq(3), eq(latestReport));
        }
    }

    @Nested
    @DisplayName("refuses")
    class Refusals {

        @Test
        @DisplayName("a case about anything other than a message, as a 403")
        void notAMessageCase() {
            CaseEntity postCase = open("POST", CaseEntity.SourceType.USER_REPORT);
            postCase.claim(REVIEWER, NOW.minusSeconds(60));
            when(cases.findByIdForReadScope(postCase.getId())).thenReturn(Optional.of(postCase));

            assertCode(() -> service(5).read(reviewer(), postCase.getId(), JUSTIFICATION), ErrorCode.FORBIDDEN);
            verify(context, never()).aroundReported(any(), anyInt(), anyInt(), any());
        }

        @Test
        @DisplayName("a message case that did not come from a participant's report")
        void notFromAReport() {
            CaseEntity raised = open("MESSAGE", CaseEntity.SourceType.STAFF_RAISED);
            raised.claim(REVIEWER, NOW.minusSeconds(60));
            when(cases.findByIdForReadScope(raised.getId())).thenReturn(Optional.of(raised));

            assertCode(() -> service(5).read(reviewer(), raised.getId(), JUSTIFICATION), ErrorCode.FORBIDDEN);
        }

        @Test
        @DisplayName("a reader who does not hold the case")
        void notAssigned() {
            CaseEntity unclaimed = open("MESSAGE", CaseEntity.SourceType.USER_REPORT);
            when(cases.findByIdForReadScope(unclaimed.getId())).thenReturn(Optional.of(unclaimed));

            assertCode(() -> service(5).read(reviewer(), unclaimed.getId(), JUSTIFICATION),
                    ErrorCode.CASE_NOT_ASSIGNED);
        }

        @Test
        @DisplayName("a reader whose lock has expired")
        void lockExpired() {
            CaseEntity stale = open("MESSAGE", CaseEntity.SourceType.USER_REPORT);
            stale.claim(REVIEWER, NOW.minus(CaseEntity.LOCK_DURATION).minusSeconds(1));
            when(cases.findByIdForReadScope(stale.getId())).thenReturn(Optional.of(stale));

            assertCode(() -> service(5).read(reviewer(), stale.getId(), JUSTIFICATION),
                    ErrorCode.CASE_NOT_ASSIGNED);
        }

        @Test
        @DisplayName("a reader who opted out of the category, as a not-found")
        void optedOut() {
            CaseEntity messageCase = claimedMessageCase();
            when(optOuts.activeCategoriesFor(any(), any()))
                    .thenReturn(Set.of(ReportReason.HARASSMENT_OR_BULLYING.name()));

            assertCode(() -> service(5).read(reviewer(), messageCase.getId(), JUSTIFICATION),
                    ErrorCode.CASE_NOT_FOUND);
            verify(audit, never()).record(any());
        }
    }

    @Test
    @DisplayName("only the subject's messages carry a sender id; the reporter is a label")
    void reporterIsNeverNamed() {
        CaseEntity messageCase = claimedMessageCase();
        when(reports.findByCase(messageCase.getId())).thenReturn(List.of(report(messageCase, NOW.minusSeconds(600))));
        UUID bystander = Uuid7.generate();
        when(context.aroundReported(any(), anyInt(), anyInt(), any())).thenReturn(Optional.of(window(
                message(REPORTER, false), message(SUBJECT, true), message(bystander, false),
                message(REPORTER, false))));

        CaseMessageService.CaseMessages read = service(5).read(reviewer(), messageCase.getId(), JUSTIFICATION);

        assertThat(read.messages()).extracting(CaseMessageService.CaseMessage::sender)
                .containsExactly("OTHER_1", "SUBJECT", "OTHER_2", "OTHER_1");
        assertThat(read.messages()).filteredOn(m -> !m.bySubject())
                .allSatisfy(m -> assertThat(m.senderId()).isNull());
        assertThat(read.messages()).filteredOn(CaseMessageService.CaseMessage::bySubject)
                .allSatisfy(m -> assertThat(m.senderId()).isEqualTo(SUBJECT));
    }

    @Test
    @DisplayName("each read is audited with the conversation, the id range, the count and the justification")
    void audited() {
        CaseEntity messageCase = claimedMessageCase();
        when(reports.findByCase(messageCase.getId())).thenReturn(List.of(report(messageCase, NOW.minusSeconds(600))));
        MessageCaseContext.CaseMessage first = message(REPORTER, false);
        MessageCaseContext.CaseMessage last = message(SUBJECT, true);
        when(context.aroundReported(any(), anyInt(), anyInt(), any())).thenReturn(Optional.of(window(first, last)));

        service(5).read(reviewer(), messageCase.getId(), JUSTIFICATION);

        ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
        verify(audit).record(entry.capture());
        assertThat(entry.getValue().toString()).doesNotContain("the words");
        assertThat(entry.getValue().after())
                .containsEntry("conversationId", CONVERSATION.toString())
                .containsEntry("firstMessageId", first.messageId().toString())
                .containsEntry("lastMessageId", last.messageId().toString())
                .containsEntry("messageCount", 2)
                .containsKeys("windowFrom", "windowTo");
        assertThat(entry.getValue().reason()).isEqualTo(JUSTIFICATION);
    }

    // ------------------------------------------------------------------ fixtures

    private CaseMessageService service(int window) {
        return new CaseMessageService(caseService, reports, context, audit, clock, window);
    }

    private CaseEntity claimedMessageCase() {
        CaseEntity messageCase = open("MESSAGE", CaseEntity.SourceType.USER_REPORT);
        messageCase.claim(REVIEWER, NOW.minusSeconds(60));
        when(cases.findByIdForReadScope(messageCase.getId())).thenReturn(Optional.of(messageCase));
        return messageCase;
    }

    private static CaseEntity open(String targetType, CaseEntity.SourceType source) {
        ReportReason reason = ReportReason.HARASSMENT_OR_BULLYING;
        PolicyCatalogue.ReasonPolicy policy = new PolicyCatalogue.ReasonPolicy(reason, 3, Duration.ofHours(4), null,
                null);
        return CaseEntity.open(Uuid7.generate(), reason, policy, source, SUBJECT, targetType, Uuid7.generate(),
                "MODERATOR", 1, NOW.minus(Duration.ofHours(4)));
    }

    private static ReportEntity report(CaseEntity moderationCase, Instant at) {
        return new ReportEntity(Uuid7.generate(), moderationCase.getId(), REPORTER,
                ReportReason.HARASSMENT_OR_BULLYING, "MESSAGE", moderationCase.getTargetId(), SUBJECT, null, false,
                "CONVERSATION", at);
    }

    private static MessageCaseContext.CaseMessage message(UUID sender, boolean anchor) {
        return new MessageCaseContext.CaseMessage(Uuid7.generate(), sender, "TEXT", "the words", anchor, false,
                NOW.minus(Duration.ofHours(2)), null);
    }

    private static MessageCaseContext.ReportedWindow window(MessageCaseContext.CaseMessage... messages) {
        return new MessageCaseContext.ReportedWindow(CONVERSATION, false, NOW.minus(Duration.ofDays(1)),
                NOW.minus(Duration.ofMinutes(10)), List.of(messages));
    }

    private static NexoraPrincipal reviewer() {
        return new NexoraPrincipal(REVIEWER, Uuid7.generate(), Set.of(Role.MODERATOR),
                Set.of(Permission.MODERATION_CASE_READ, Permission.MODERATION_MESSAGE_READ_CASE),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }

    private static void assertCode(org.assertj.core.api.ThrowableAssert.ThrowingCallable call, ErrorCode code) {
        assertThatThrownBy(call).isInstanceOfSatisfying(NexoraException.class,
                e -> assertThat(e.code()).isEqualTo(code));
    }
}
