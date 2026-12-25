package com.nexora.moderation.domain;

import com.nexora.moderation.infrastructure.AppealRepository;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.lang.reflect.RecordComponent;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@DisplayName("appeal queue reviewer context")
class AppealQueueContextTest {

    private static final Instant NOW = Instant.parse("2026-12-25T12:00:00Z");
    private static final UUID APPELLANT = UUID.randomUUID();
    private static final UUID ORIGINAL_DECIDER = UUID.randomUUID();
    private static final UUID VIEWER = UUID.randomUUID();
    private static final UUID DECISION_ID = UUID.randomUUID();
    private static final UUID CASE_ID = UUID.randomUUID();
    private static final String POLICY = "spam.unsolicited-bulk-content";

    private final AppealRepository appeals = mock(AppealRepository.class);
    private final DecisionRepository decisions = mock(DecisionRepository.class);
    private final DecisionRepository.AppealReviewRow original = mock(DecisionRepository.AppealReviewRow.class);
    private final AppealService service = new AppealService(appeals, decisions, mock(CaseRepository.class),
            mock(EnforcementService.class), mock(DecisionService.ModerationAuditPort.class),
            Clock.fixed(NOW, ZoneOffset.UTC));

    private final AppealEntity appeal = new AppealEntity(UUID.randomUUID(), DECISION_ID, APPELLANT,
            "Original text was mine.", "OTHER", NOW.minusSeconds(120), NOW.plus(Duration.ofDays(7)));

    @BeforeEach
    void fixture() {
        when(appeals.findQueue(any())).thenReturn(List.of(appeal));
        when(decisions.findAppealReviewRows(List.of(DECISION_ID))).thenReturn(List.of(original));
        when(original.getDecisionId()).thenReturn(DECISION_ID);
        when(original.getCaseId()).thenReturn(CASE_ID);
        when(original.getSubjectUserId()).thenReturn(APPELLANT);
        when(original.getDecidedBy()).thenReturn(ORIGINAL_DECIDER);
        when(original.getAction()).thenReturn("FEATURE_RESTRICTION");
        when(original.getPolicyRule()).thenReturn(POLICY);
        when(original.getDurationSeconds()).thenReturn(1800);
    }

    @Test
    @DisplayName("an independent senior reviewer sees the exact minimal original decision and can act")
    void qualifiedReviewer() {
        AppealService.Queued result = service.queue(senior(VIEWER), 50).getFirst();

        assertThat(result.canAssign()).isTrue();
        assertThat(result.canDecide()).isTrue();
        assertThat(result.originalDecision()).isEqualTo(
                new AppealService.OriginalDecisionContext(CASE_ID, "FEATURE_RESTRICTION", POLICY, 1800));
        verify(decisions).findAppealReviewRows(List.of(DECISION_ID));
    }

    @Test
    @DisplayName("support can still route appeals, but does not load private decision context or get write controls")
    void supportReadOnly() {
        AppealService.Queued result = service.queue(principal(VIEWER, Role.SUPPORT,
                Set.of(Permission.APPEALS_APPEAL_READ_ANY)), 1).getFirst();

        assertThat(result.statement()).isEqualTo("Original text was mine.");
        assertThat(result.canAssign()).isFalse();
        assertThat(result.canDecide()).isFalse();
        assertThat(result.originalDecision()).isNull();
        verifyNoInteractions(decisions);
    }

    @Test
    @DisplayName("a caller without queue read permission cannot read records")
    void noReadPermission() {
        assertThatThrownBy(() -> service.queue(principal(VIEWER, Role.MODERATOR,
                Set.of(Permission.APPEALS_APPEAL_DECIDE)), 1))
                .isInstanceOfSatisfying(NexoraException.class,
                        error -> assertThat(error.code()).isEqualTo(ErrorCode.FORBIDDEN));
        verifyNoInteractions(appeals, decisions);
    }

    @Test
    @DisplayName("the appellant and original decider are not offered review context or controls")
    void notOriginalDecider() {
        for (UUID prohibited : Set.of(APPELLANT, ORIGINAL_DECIDER)) {
            AppealService.Queued result = service.queue(senior(prohibited), 1).getFirst();
            assertThat(result.canAssign()).isFalse();
            assertThat(result.canDecide()).isFalse();
            assertThat(result.originalDecision()).isNull();
        }
    }

    @Test
    @DisplayName("severe enforcement context is withheld from a reviewer without severe decision permission")
    void severeBoundary() {
        when(original.getAction()).thenReturn("PERMANENT_BAN");
        AppealService.Queued result = service.queue(principal(VIEWER, Role.MODERATOR,
                Set.of(Permission.APPEALS_APPEAL_READ_ANY, Permission.APPEALS_APPEAL_DECIDE)), 1).getFirst();

        assertThat(result.canDecide()).isFalse();
        assertThat(result.originalDecision()).isNull();
        assertThat(service.queue(senior(VIEWER), 1).getFirst().originalDecision().action())
                .isEqualTo("PERMANENT_BAN");
    }

    @Test
    @DisplayName("an absent or mismatched original decision fails closed instead of offering a blind review")
    void missingOrMismatchedOriginal() {
        when(decisions.findAppealReviewRows(List.of(DECISION_ID))).thenReturn(List.of());
        AppealService.Queued absent = service.queue(senior(VIEWER), 1).getFirst();
        assertThat(absent.originalDecision()).isNull();
        assertThat(absent.canAssign()).isFalse();
        assertThat(absent.canDecide()).isFalse();

        when(decisions.findAppealReviewRows(List.of(DECISION_ID))).thenReturn(List.of(original));
        when(original.getSubjectUserId()).thenReturn(UUID.randomUUID());
        AppealService.Queued mismatch = service.queue(senior(VIEWER), 1).getFirst();
        assertThat(mismatch.originalDecision()).isNull();
        assertThat(mismatch.canAssign()).isFalse();
        assertThat(mismatch.canDecide()).isFalse();
    }

    @Test
    @DisplayName("the response cannot carry the private rationale, reviewer identity or evidence")
    void minimalContextShape() {
        assertThat(Arrays.stream(AppealService.OriginalDecisionContext.class.getRecordComponents())
                .map(RecordComponent::getName).toList())
                .containsExactly("caseId", "action", "policyRule", "durationSeconds");
        assertThat(Arrays.stream(AppealService.Mine.class.getRecordComponents())
                .map(RecordComponent::getName).toList())
                .doesNotContain("originalDecision", "canAssign", "canDecide");
    }

    private static NexoraPrincipal senior(UUID userId) {
        return principal(userId, Role.SENIOR_MODERATOR,
                Set.of(Permission.APPEALS_APPEAL_READ_ANY, Permission.APPEALS_APPEAL_ASSIGN,
                        Permission.APPEALS_APPEAL_DECIDE, Permission.APPEALS_APPEAL_DECIDE_SEVERE));
    }

    private static NexoraPrincipal principal(UUID userId, Role role, Set<String> permissions) {
        return new NexoraPrincipal(userId, UUID.randomUUID(), Set.of(role), permissions,
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }
}
