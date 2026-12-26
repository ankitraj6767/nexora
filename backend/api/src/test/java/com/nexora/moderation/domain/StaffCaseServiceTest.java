package com.nexora.moderation.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.moderation.api.AccountStanding;
import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.moderation.infrastructure.ModerationQueryStore;
import com.nexora.moderation.infrastructure.ReportRepository;
import com.nexora.moderation.infrastructure.SafetyLabelRepository;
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
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Staff-raised cases enter the ordinary queue, once per target, audited in the same transaction.
 *
 * <p>Unit-level, with the repositories mocked, because the properties are about what is and is not written: a
 * second request must not create a second case, a message must never become a case without a participant's
 * report, and severity can only move a case up.
 */
@DisplayName("staff-raised cases")
class StaffCaseServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");
    private static final UUID STAFF = Uuid7.generate();
    private static final UUID POST_ID = Uuid7.generate();
    private static final UUID AUTHOR = Uuid7.generate();
    private static final String NOTE = "Found through a trust and safety sweep of the tag.";

    private final CaseRepository cases = Mockito.mock(CaseRepository.class);
    private final StaffTargetResolver targets = Mockito.mock(StaffTargetResolver.class);
    private final PolicyCatalogue policies = Mockito.mock(PolicyCatalogue.class);
    private final AccountStandingService standing = Mockito.mock(AccountStandingService.class);
    private final AccountDirectory accounts = Mockito.mock(AccountDirectory.class);
    private final SafetyLabelRepository labels = Mockito.mock(SafetyLabelRepository.class);
    private final ModerationQueryStore store = Mockito.mock(ModerationQueryStore.class);
    private final AuditRecorder audit = Mockito.mock(AuditRecorder.class);
    private final CaseService.WellbeingOptOutRepositoryPort optOuts =
            Mockito.mock(CaseService.WellbeingOptOutRepositoryPort.class);
    private final Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);

    private final CaseService caseService = new CaseService(cases, Mockito.mock(ReportRepository.class),
            Mockito.mock(DecisionRepository.class), Mockito.mock(StrikeRepository.class), optOuts, accounts,
            store, audit, clock);

    private final StaffCaseService service = new StaffCaseService(cases, caseService, targets, policies,
            new TriageScorer(), standing, accounts, labels, store, audit, clock);

    @BeforeEach
    void setUp() {
        when(optOuts.activeCategoriesFor(any(), any())).thenReturn(Set.of());
        when(policies.inForce()).thenReturn(policy());
        when(standing.standingOf(any())).thenReturn(AccountStanding.Standing.CLEAN);
        when(accounts.findById(any())).thenReturn(Optional.empty());
        when(targets.resolve("POST", POST_ID)).thenReturn(Optional.of(new StaffTargetResolver.Resolved(
                "POST", POST_ID, AUTHOR, "snapshot", List.of("body"))));
        when(cases.findOpenForTarget("POST", POST_ID)).thenReturn(Optional.empty());
        when(cases.saveAndFlush(any())).thenAnswer(invocation -> invocation.getArgument(0));
        when(labels.findActive(anyString(), any())).thenReturn(Optional.empty());
    }

    @Nested
    @DisplayName("a new case")
    class NewCase {

        @Test
        @DisplayName("is STAFF_RAISED, routed by the reason's policy and about the content's author")
        void entersTheOrdinaryQueue() {
            StaffCaseService.Opened opened = service.open(moderator(), command("SPAM", null));

            assertThat(opened.created()).isTrue();
            var targetLockOrder = Mockito.inOrder(cases);
            targetLockOrder.verify(cases).lockTargetCase("POST", POST_ID);
            targetLockOrder.verify(cases).findOpenForTarget("POST", POST_ID);
            ArgumentCaptor<CaseEntity> saved = ArgumentCaptor.forClass(CaseEntity.class);
            verify(cases).saveAndFlush(saved.capture());
            CaseEntity created = saved.getValue();
            assertThat(created.getSourceType()).isEqualTo(CaseEntity.SourceType.STAFF_RAISED);
            assertThat(created.getStatus()).isEqualTo(CaseEntity.Status.OPEN);
            assertThat(created.getQueueName()).isEqualTo("SEV_LOW");
            assertThat(created.getSubjectUserId()).isEqualTo(AUTHOR);
            assertThat(created.getAssigneeId())
                    .as("opening is not claiming: the opener holds no lock and must claim like anybody else")
                    .isNull();
            assertThat(opened.summary().caseId()).isEqualTo(created.getId());
        }

        @Test
        @DisplayName("records the note on the case and writes a purpose-built audit row")
        void isAuditedAndAnnotated() {
            StaffCaseService.Opened opened = service.open(moderator(), command("SPAM", null));

            verify(store).insertNote(any(), eq(opened.caseId()), eq(STAFF), eq("COMMENT"), eq(NOTE), any(), any(),
                    eq(NOW));
            ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
            verify(audit).record(entry.capture());
            assertThat(entry.getValue().action()).isEqualTo("moderation.case.opened");
            assertThat(entry.getValue().targetType()).isEqualTo("MODERATION_CASE");
            assertThat(entry.getValue().targetId()).isEqualTo(opened.caseId());
            assertThat(entry.getValue().subjectUserId()).isEqualTo(AUTHOR);
            assertThat(entry.getValue().reason()).isEqualTo(NOTE);
            assertThat(entry.getValue().after()).containsEntry("created", true)
                    .containsEntry("sourceType", "STAFF_RAISED");
        }

        @Test
        @DisplayName("can have its severity raised, which re-routes it")
        void severityCanBeRaised() {
            service.open(moderator(), command("SPAM", 4));

            ArgumentCaptor<CaseEntity> saved = ArgumentCaptor.forClass(CaseEntity.class);
            verify(cases).saveAndFlush(saved.capture());
            assertThat(saved.getValue().getSeverity()).isEqualTo(4);
            assertThat(saved.getValue().getQueueName()).isEqualTo("SEV_HIGH");
        }

        @Test
        @DisplayName("cannot have its severity lowered below the reason's policy")
        void severityCannotBeLowered() {
            service.open(moderator(), command("HATE_SPEECH", 1));

            ArgumentCaptor<CaseEntity> saved = ArgumentCaptor.forClass(CaseEntity.class);
            verify(cases).saveAndFlush(saved.capture());
            assertThat(saved.getValue().getSeverity()).isEqualTo(4);
        }

        @Test
        @DisplayName("is contained pending review for an immediate-escalation reason, as report intake does")
        void immediateReasonsAreContained() {
            StaffCaseService.Opened opened = service.open(moderator(), command("CHILD_SAFETY", null));

            assertThat(opened.contained()).isTrue();
            ArgumentCaptor<SafetyLabelEntity> label = ArgumentCaptor.forClass(SafetyLabelEntity.class);
            verify(labels).save(label.capture());
            assertThat(label.getValue().getLabelType()).isEqualTo(SafetyLabelEntity.LabelType.PENDING_REVIEW);
            assertThat(label.getValue().getContentId()).isEqualTo(POST_ID);
        }

        @ParameterizedTest
        @ValueSource(strings = {"COMMUNITY", "PAGE"})
        void urgentContainerCaseIsEscalatedWithoutClaimingUnsupportedContainment(String type) {
            UUID id = Uuid7.generate();
            when(targets.resolve(type,id)).thenReturn(Optional.of(new StaffTargetResolver.Resolved(
                    type,id,AUTHOR,"synthetic shell",List.of())));
            when(cases.findOpenForTarget(type,id)).thenReturn(Optional.empty());
            var opened = service.open(moderator(), new StaffCaseService.Command(type,id,"CHILD_SAFETY",NOTE,null));
            assertThat(opened.created()).isTrue();
            assertThat(opened.contained()).isFalse();
            ArgumentCaptor<CaseEntity> saved = ArgumentCaptor.forClass(CaseEntity.class);
            verify(cases).saveAndFlush(saved.capture());
            assertThat(saved.getValue().getQueueName()).isEqualTo("SEV_CRITICAL");
            verify(labels, never()).save(any());
        }
    }

    @Nested
    @DisplayName("an existing open case")
    class Idempotency {

        @Test
        @DisplayName("is returned with created=false, and no second case is written")
        void returnsTheExistingCase() {
            CaseEntity existing = existingCase("SEV_STANDARD", ReportReason.HARASSMENT_OR_BULLYING);
            when(cases.findOpenForTarget("POST", POST_ID)).thenReturn(Optional.of(existing));

            StaffCaseService.Opened opened = service.open(moderator(), command("SPAM", null));

            assertThat(opened.created()).isFalse();
            assertThat(opened.caseId()).isEqualTo(existing.getId());
            assertThat(opened.summary()).isNotNull();
            verify(cases, never()).saveAndFlush(any());
            verify(store).insertNote(any(), eq(existing.getId()), eq(STAFF), eq("COMMENT"), eq(NOTE), any(), any(),
                    eq(NOW));
            ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
            verify(audit).record(entry.capture());
            assertThat(entry.getValue().action()).isEqualTo("moderation.case.joined");
        }

        @Test
        @DisplayName("is not described to a reviewer whose roles do not admit its queue")
        void restrictedQueueIsNotDescribed() {
            CaseEntity existing = existingCase("MINOR_SAFETY", ReportReason.UNDERAGE_USER);
            when(cases.findOpenForTarget("POST", POST_ID)).thenReturn(Optional.of(existing));

            StaffCaseService.Opened opened = service.open(moderator(), command("SPAM", null));

            assertThat(opened.created()).isFalse();
            assertThat(opened.caseId()).isEqualTo(existing.getId());
            assertThat(opened.summary()).as("a MODERATOR cannot read MINOR_SAFETY").isNull();
        }
    }

    @Nested
    @DisplayName("refusals")
    class Refusals {

        @Test
        @DisplayName("a message can never become a staff-raised case")
        void messagesAreRefused() {
            assertThatThrownBy(() -> service.open(moderator(),
                    new StaffCaseService.Command("MESSAGE", Uuid7.generate(), "SPAM", NOTE, null)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));
            verify(targets, never()).resolve(any(), any());
        }

        @Test
        @DisplayName("an unknown target is a 404, and nothing is written")
        void unknownTarget() {
            when(targets.resolve("POST", POST_ID)).thenReturn(Optional.empty());

            assertThatThrownBy(() -> service.open(moderator(), command("SPAM", null)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.NOT_FOUND));
            verify(audit, never()).record(any());
        }

        @Test
        @DisplayName("an unknown reason is a validation error")
        void unknownReason() {
            assertThatThrownBy(() -> service.open(moderator(), command("NOT_A_REASON", null)))
                    .isInstanceOfSatisfying(NexoraException.class,
                            e -> assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED));
        }
    }

    // ------------------------------------------------------------------ fixtures

    private static StaffCaseService.Command command(String reason, Integer severity) {
        return new StaffCaseService.Command("post", POST_ID, reason, NOTE, severity);
    }

    private CaseEntity existingCase(String queue, ReportReason reason) {
        PolicyCatalogue.ReasonPolicy rp = new PolicyCatalogue.ReasonPolicy(reason, 3, Duration.ofHours(4), null,
                null);
        CaseEntity entity = CaseEntity.open(Uuid7.generate(), reason, rp, CaseEntity.SourceType.USER_REPORT,
                AUTHOR, "POST", POST_ID, "MODERATOR", 1, NOW.minusSeconds(3600));
        if (!entity.getQueueName().equals(queue)) {
            entity.claim(UUID.randomUUID(), NOW);
            entity.escalate(queue, "MODERATOR");
        }
        return entity;
    }

    private static PolicyCatalogue.Policy policy() {
        Map<ReportReason, PolicyCatalogue.ReasonPolicy> reasons = new EnumMap<>(ReportReason.class);
        for (ReportReason reason : ReportReason.values()) {
            int severity = switch (reason) {
                case CHILD_SAFETY -> 5;
                case HATE_SPEECH -> 4;
                default -> 2;
            };
            reasons.put(reason, new PolicyCatalogue.ReasonPolicy(reason, severity, Duration.ofHours(4), null,
                    reason == ReportReason.CHILD_SAFETY ? "IMMEDIATE" : null));
        }
        return new PolicyCatalogue.Policy(1, Instant.EPOCH, null, reasons, Map.of("severityNorm", 40));
    }

    private static NexoraPrincipal moderator() {
        return new NexoraPrincipal(
                STAFF,
                Uuid7.generate(),
                Set.of(Role.MODERATOR),
                Set.of(Permission.MODERATION_CASE_CREATE, Permission.MODERATION_CASE_READ),
                NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("password", "totp"),
                null,
                null,
                "en", null);
    }
}
