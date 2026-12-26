package com.nexora.moderation.domain;

import com.nexora.moderation.infrastructure.AppealRepository;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import jakarta.persistence.LockModeType;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("terminal appeal decisions")
class AppealTerminalStateTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final UUID APPELLANT = UUID.randomUUID();
    private static final UUID ORIGINAL_DECIDER = UUID.randomUUID();
    private static final UUID REVIEWER = UUID.randomUUID();
    private static final UUID OTHER_REVIEWER = UUID.randomUUID();
    private static final UUID APPEAL_ID = UUID.randomUUID();
    private static final UUID DECISION_ID = UUID.randomUUID();

    private final AppealRepository appeals = mock(AppealRepository.class);
    private final DecisionRepository decisions = mock(DecisionRepository.class);
    private final CaseRepository cases = mock(CaseRepository.class);
    private final EnforcementService enforcement = mock(EnforcementService.class);
    private final DecisionService.ModerationAuditPort audit = mock(DecisionService.ModerationAuditPort.class);
    private final AppealService service = new AppealService(appeals, decisions, cases, enforcement, audit,
            Clock.fixed(NOW, ZoneOffset.UTC));

    private final AppealEntity appeal = new AppealEntity(APPEAL_ID, DECISION_ID, APPELLANT,
            "Synthetic appeal", "OTHER", NOW.minusSeconds(120), NOW.plus(Duration.ofDays(7)));
    private final DecisionEntity original = new DecisionEntity(DECISION_ID, UUID.randomUUID(), ORIGINAL_DECIDER,
            DecisionEntity.Action.WARNING, 1, "spam.unsolicited-bulk-content", "Internal rationale", null, 1,
            APPELLANT, null, NOW.minusSeconds(180));

    @BeforeEach
    void fixture() {
        when(appeals.findByIdForUpdate(APPEAL_ID)).thenReturn(Optional.of(appeal));
        when(decisions.findById(DECISION_ID)).thenReturn(Optional.of(original));
        when(decisions.findByIdForUpdate(DECISION_ID)).thenReturn(Optional.of(original));
    }

    @Test
    @DisplayName("assignment cannot reopen a decided appeal or alter its outcome")
    void assignmentCannotReopen() {
        appeal.assignTo(REVIEWER);
        appeal.decide(REVIEWER, AppealEntity.Outcome.UPHELD, "The original stands.", NOW);

        assertConflict(() -> service.assign(senior(OTHER_REVIEWER), APPEAL_ID));

        assertThat(appeal.getStatus()).isEqualTo(AppealEntity.Status.DECIDED);
        assertThat(appeal.getAssigneeId()).isEqualTo(REVIEWER);
        assertThat(appeal.getDecidedBy()).isEqualTo(REVIEWER);
        assertThat(appeal.getOutcome()).isEqualTo(AppealEntity.Outcome.UPHELD);
        assertThat(appeal.getOutcomeNote()).isEqualTo("The original stands.");
        assertThat(appeal.getDecidedAt()).isEqualTo(NOW);
        verify(appeals).findByIdForUpdate(APPEAL_ID);
        verify(appeals, never()).save(any());
        verifyNoInteractions(enforcement, audit);
    }

    @Test
    @DisplayName("legacy status corruption cannot conceal an already recorded decision")
    void legacyStatusDoesNotReopen() {
        appeal.decide(REVIEWER, AppealEntity.Outcome.UPHELD, "Original answer.", NOW);
        ReflectionTestUtils.setField(appeal, "status", "IN_REVIEW");

        assertThat(appeal.isDecided()).isTrue();
        assertThat(appeal.getStatus()).isEqualTo(AppealEntity.Status.DECIDED);
        assertConflict(() -> service.assign(senior(OTHER_REVIEWER), APPEAL_ID));
        assertConflict(() -> service.decide(senior(OTHER_REVIEWER), APPEAL_ID, "OVERTURNED", "Try again"));

        assertThat(appeal.getOutcomeNote()).isEqualTo("Original answer.");
        verify(appeals, never()).save(any());
        verifyNoInteractions(enforcement, audit);
    }

    @Test
    @DisplayName("an accepted reversal is recorded once and neither assignment nor retry can repeat it")
    void aDecisionIsRecordedOnce() {
        NexoraPrincipal reviewer = senior(REVIEWER);
        AppealService.Decided result = service.decide(reviewer, APPEAL_ID, "OVERTURNED", "New evidence.");

        assertThat(result).isEqualTo(new AppealService.Decided(APPEAL_ID, "OVERTURNED", true));
        assertThat(original.isReversed()).isTrue();
        assertConflict(() -> service.assign(senior(OTHER_REVIEWER), APPEAL_ID));
        assertConflict(() -> service.decide(senior(OTHER_REVIEWER), APPEAL_ID, "UPHELD", "Different answer"));

        assertThat(appeal.getOutcome()).isEqualTo(AppealEntity.Outcome.OVERTURNED);
        assertThat(appeal.getOutcomeNote()).isEqualTo("New evidence.");
        verify(appeals, times(3)).findByIdForUpdate(APPEAL_ID);
        verify(appeals).save(appeal);
        verify(decisions).save(original);
        verify(enforcement).reverse(original, REVIEWER, "Reversed by appeal " + APPEAL_ID);
        verify(audit).recordAppealOutcome(reviewer, appeal, original);
    }

    @Test
    @DisplayName("the appellant and original decider remain unable to assign or decide an open appeal")
    void separationOfDuties() {
        for (UUID prohibited : Set.of(APPELLANT, ORIGINAL_DECIDER)) {
            NexoraPrincipal actor = senior(prohibited);
            assertThatThrownBy(() -> service.assign(actor, APPEAL_ID))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));
            assertThatThrownBy(() -> service.decide(actor, APPEAL_ID, "UPHELD", "No change"))
                    .isInstanceOfSatisfying(NexoraException.class,
                            error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));
        }
        assertThat(appeal.getStatus()).isEqualTo(AppealEntity.Status.RECEIVED);
        verify(appeals, never()).save(any());
        verifyNoInteractions(enforcement, audit);
    }

    @Test
    @DisplayName("an independent reviewer can still take a received appeal")
    void independentAssignment() {
        service.assign(senior(REVIEWER), APPEAL_ID);

        assertThat(appeal.getStatus()).isEqualTo(AppealEntity.Status.IN_REVIEW);
        assertThat(appeal.getAssigneeId()).isEqualTo(REVIEWER);
        verify(appeals).findByIdForUpdate(APPEAL_ID);
        verify(appeals).save(appeal);
    }

    @Test
    @DisplayName("assignment retry is a no-op and a different reviewer cannot overwrite the in-review owner")
    void assignedOwnerCannotBeReplaced() {
        service.assign(senior(REVIEWER), APPEAL_ID);
        service.assign(senior(REVIEWER), APPEAL_ID);
        assertConflict(() -> service.assign(senior(OTHER_REVIEWER), APPEAL_ID));

        assertThat(appeal.getStatus()).isEqualTo(AppealEntity.Status.IN_REVIEW);
        assertThat(appeal.getAssigneeId()).isEqualTo(REVIEWER);
        verify(appeals, times(3)).findByIdForUpdate(APPEAL_ID);
        verify(appeals).save(appeal);
        verifyNoInteractions(enforcement, audit);
        assertThatThrownBy(() -> appeal.assignTo(OTHER_REVIEWER)).isInstanceOf(IllegalStateException.class);
        appeal.assignTo(REVIEWER);
        assertThat(appeal.getAssigneeId()).isEqualTo(REVIEWER);
    }

    @Test
    @DisplayName("both writes use a repository lookup with a database write lock")
    void lockingContract() throws NoSuchMethodException {
        Lock lock = AppealRepository.class.getMethod("findByIdForUpdate", UUID.class).getAnnotation(Lock.class);
        assertThat(lock).isNotNull();
        assertThat(lock.value()).isEqualTo(LockModeType.PESSIMISTIC_WRITE);
    }

    @Test
    @DisplayName("the aggregate itself rejects terminal-state mutation")
    void aggregateDefense() {
        appeal.decide(REVIEWER, AppealEntity.Outcome.UPHELD, "Original answer.", NOW);

        assertThatThrownBy(() -> appeal.assignTo(OTHER_REVIEWER)).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> appeal.decide(OTHER_REVIEWER, AppealEntity.Outcome.INVALID, null, NOW))
                .isInstanceOf(IllegalStateException.class);
        assertThat(appeal.getOutcomeNote()).isEqualTo("Original answer.");
    }

    private static void assertConflict(Runnable action) {
        assertThatThrownBy(action::run).isInstanceOfSatisfying(NexoraException.class,
                error -> assertThat(error.code()).isEqualTo(ErrorCode.CONFLICT));
    }

    private static NexoraPrincipal senior(UUID userId) {
        return new NexoraPrincipal(userId, UUID.randomUUID(), Set.of(Role.SENIOR_MODERATOR),
                Set.of(Permission.APPEALS_APPEAL_ASSIGN, Permission.APPEALS_APPEAL_READ_ANY,
                        Permission.APPEALS_APPEAL_DECIDE, Permission.APPEALS_APPEAL_DECIDE_SEVERE),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }
}
