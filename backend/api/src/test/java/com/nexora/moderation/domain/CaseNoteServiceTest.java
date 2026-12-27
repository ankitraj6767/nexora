package com.nexora.moderation.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.moderation.infrastructure.ModerationQueryStore;
import com.nexora.moderation.infrastructure.ReportRepository;
import com.nexora.moderation.infrastructure.StrikeRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.pagination.Page;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import com.nexora.platform.security.audit.AuditRecorder;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Reviewer case notes: validated, gated by the case read, audited without their text, paged. */
@DisplayName("case notes")
class CaseNoteServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");
    private static final UUID REVIEWER = Uuid7.generate();
    private static final UUID SUBJECT = Uuid7.generate();

    private final CaseRepository cases = Mockito.mock(CaseRepository.class);
    private final ModerationQueryStore store = Mockito.mock(ModerationQueryStore.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final SignedCursor cursors = Mockito.mock(SignedCursor.class);
    private final AuditRecorder audit = Mockito.mock(AuditRecorder.class);
    private final CaseService.WellbeingOptOutRepositoryPort optOuts =
            Mockito.mock(CaseService.WellbeingOptOutRepositoryPort.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    private final CaseService caseService = new CaseService(cases, Mockito.mock(ReportRepository.class),
            Mockito.mock(DecisionRepository.class), Mockito.mock(StrikeRepository.class), optOuts, accounts,
            store, audit, clock);
    private final CaseNoteService service = new CaseNoteService(caseService, store, accounts, cursors, audit, clock);

    private CaseEntity moderationCase;

    @BeforeEach
    void setUp() {
        when(optOuts.activeCategoriesFor(any(), any())).thenReturn(Set.of());
        when(cursors.decode(any(), any(), anyString(), anyString())).thenReturn(Optional.empty());
        when(cursors.encode(any())).thenReturn("next-page");
        when(accounts.findAllById(any())).thenReturn(List.of());
        ReportReason reason = ReportReason.SPAM;
        moderationCase = CaseEntity.open(Uuid7.generate(), reason,
                new PolicyCatalogue.ReasonPolicy(reason, 2, Duration.ofHours(24), null, null),
                CaseEntity.SourceType.USER_REPORT, SUBJECT, "POST", Uuid7.generate(), "MODERATOR", 1,
                NOW.minusSeconds(3600));
        when(cases.findByIdForReadScope(moderationCase.getId())).thenReturn(Optional.of(moderationCase));
        when(cases.findByIdForUpdate(moderationCase.getId())).thenReturn(Optional.of(moderationCase));
    }

    @Test
    @DisplayName("strips the body and refuses one that is empty, too short or too long")
    void validates() {
        assertThat(CaseNoteService.normalise("  Checked the linked ticket.\nNothing new.  "))
                .isEqualTo("Checked the linked ticket.\nNothing new.");
        for (String bad : new String[] {null, "   ", "ok", "x".repeat(CaseNoteService.BODY_MAX + 1)}) {
            assertThatThrownBy(() -> CaseNoteService.normalise(bad))
                    .isInstanceOfSatisfying(NexoraException.class, e -> {
                        assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
                        assertThat(e.details()).extracting(NexoraException.FieldError::field)
                                .containsExactly("body");
                    });
        }
    }

    @Test
    @DisplayName("appends a COMMENT note and audits its length, never its text")
    void addsAndAudits() {
        CaseNoteService.NoteView note = service.add(reviewer(), moderationCase.getId(), "Asked a senior to look.");

        verify(store).insertNote(eq(note.noteId()), eq(moderationCase.getId()), eq(REVIEWER), eq("COMMENT"),
                eq("Asked a senior to look."), eq(null), eq(null), eq(NOW));
        assertThat(note.byYou()).isTrue();

        ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
        verify(audit).record(entry.capture());
        assertThat(entry.getValue().action()).isEqualTo("moderation.case.note_added");
        assertThat(entry.getValue().subjectUserId()).isEqualTo(SUBJECT);
        assertThat(entry.getValue().after()).containsEntry("length", "Asked a senior to look.".length());
        assertThat(entry.getValue().after().values()).doesNotContain("Asked a senior to look.");
        assertThat(entry.getValue().reason()).isNull();
    }

    @Test
    @DisplayName("an opted-out reviewer can neither read nor add notes, and nothing is written")
    void optOutApplies() {
        when(optOuts.activeCategoriesFor(any(), any())).thenReturn(Set.of("SPAM"));

        assertThatThrownBy(() -> service.add(reviewer(), moderationCase.getId(), "A note on a hidden case."))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.CASE_NOT_FOUND));
        assertThatThrownBy(() -> service.list(reviewer(), moderationCase.getId(), null, null))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.CASE_NOT_FOUND));
        verify(store, never()).insertNote(any(), any(), any(), any(), any(), any(), any(), any());
        verify(audit, never()).record(any());
    }

    @Test
    @DisplayName("lists oldest first, one past the page to know there is more, and marks your own notes")
    void pages() {
        UUID colleague = Uuid7.generate();
        List<ModerationQueryStore.NoteRow> rows = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            rows.add(new ModerationQueryStore.NoteRow(Uuid7.generate(), i == 0 ? REVIEWER : colleague, "COMMENT",
                    "note " + i, null, null, NOW.minusSeconds(300 - i)));
        }
        when(store.notesPage(eq(moderationCase.getId()), any(), any(), anyInt())).thenReturn(rows);

        Page<CaseNoteService.NoteView> page = service.list(reviewer(), moderationCase.getId(), null, 2);

        verify(store).notesPage(moderationCase.getId(), null, null, 3);
        assertThat(page.items()).hasSize(2);
        assertThat(page.nextCursor()).isEqualTo("next-page");
        assertThat(page.items()).extracting(CaseNoteService.NoteView::byYou).containsExactly(true, false);
        verify(audit).record(any());
    }

    @Test
    @DisplayName("escalating persists the reviewer's note as an ESCALATION note with both queues, audited by length")
    void escalationNotePersisted() {
        moderationCase.claim(REVIEWER, NOW);
        String fromQueue = moderationCase.getQueueName();

        caseService.escalate(reviewer(), moderationCase.getId(), "  Possible coordinated campaign.  ");

        String toQueue = moderationCase.getQueueName();
        verify(store).insertNote(any(UUID.class), eq(moderationCase.getId()), eq(REVIEWER), eq("ESCALATION"),
                eq("Possible coordinated campaign."), eq(fromQueue), eq(toQueue), eq(NOW));
        ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
        verify(audit).record(entry.capture());
        assertThat(entry.getValue().action()).isEqualTo("moderation.case.escalated");
        assertThat(entry.getValue().targetId()).isEqualTo(moderationCase.getId());
        assertThat(entry.getValue().subjectUserId()).isEqualTo(SUBJECT);
        assertThat(entry.getValue().before()).containsEntry("queue", fromQueue);
        assertThat(entry.getValue().after()).containsEntry("queue", toQueue).containsEntry("kind", "ESCALATION")
                .containsEntry("withNote", true).containsEntry("length", "Possible coordinated campaign.".length());
        assertThat(entry.getValue().after().values()).doesNotContain("Possible coordinated campaign.");
        // Returned to the queue for different eyes.
        assertThat(moderationCase.getAssigneeId()).isNull();
    }

    @Test
    @DisplayName("an escalation without a note still leaves an ESCALATION note recording the move")
    void escalationWithoutNote() {
        moderationCase.claim(REVIEWER, NOW);
        String fromQueue = moderationCase.getQueueName();

        caseService.escalate(reviewer(), moderationCase.getId(), "   ");

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(store).insertNote(any(UUID.class), eq(moderationCase.getId()), eq(REVIEWER), eq("ESCALATION"),
                body.capture(), eq(fromQueue), eq(moderationCase.getQueueName()), eq(NOW));
        assertThat(body.getValue()).isNotBlank().contains(fromQueue).endsWith("without a note.");
        ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
        verify(audit).record(entry.capture());
        assertThat(entry.getValue().after()).containsEntry("withNote", false).containsEntry("length", 0);
    }

    @Test
    @DisplayName("escalating a case you do not hold writes no note and no audit row")
    void escalationRequiresAssignment() {
        assertThatThrownBy(() -> caseService.escalate(reviewer(), moderationCase.getId(), "Not mine."))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.CASE_NOT_ASSIGNED));
        verify(store, never()).insertNote(any(), any(), any(), anyString(), anyString(), any(), any(), any());
        verify(audit, never()).record(any());
    }

    @Test
    @DisplayName("an over-long escalation note is refused before anything changes")
    void escalationNoteTooLong() {
        moderationCase.claim(REVIEWER, NOW);
        String longNote = "x".repeat(CaseNoteService.BODY_MAX + 1);
        assertThatThrownBy(() -> caseService.escalate(reviewer(), moderationCase.getId(), longNote))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
        verify(store, never()).insertNote(any(), any(), any(), anyString(), anyString(), any(), any(), any());
        assertThat(moderationCase.getAssigneeId()).isEqualTo(REVIEWER);
    }

    @Test
    @DisplayName("the stored escalation body: the reviewer's words, else a statement of the move")
    void escalationNoteBody() {
        assertThat(CaseService.escalationNoteBody(" See the linked cluster. ", "SEV_STANDARD", "SEV_HIGH"))
                .isEqualTo("See the linked cluster.");
        assertThat(CaseService.escalationNoteBody("", "SEV_STANDARD", "SEV_HIGH"))
                .isEqualTo("Escalated from SEV_STANDARD to SEV_HIGH without a note.");
        assertThat(CaseService.escalationNoteBody(null, "IP_LEGAL", "IP_LEGAL"))
                .isEqualTo("Escalated within IP_LEGAL without a note.");
    }

    private static NexoraPrincipal reviewer() {
        return new NexoraPrincipal(REVIEWER, Uuid7.generate(), Set.of(Role.MODERATOR),
                Set.of(Permission.MODERATION_CASE_READ, Permission.MODERATION_CASE_COMMENT),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }
}
