package com.nexora.moderation.domain;

import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.infrastructure.CaseRepository;
import com.nexora.moderation.infrastructure.DecisionRepository;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The two-person control on an irreversible action, asserted as a condition rather than a record.
 *
 * <h2>What was wrong</h2>
 * {@code decide()} called {@code enforcement.apply()} unconditionally and then reported
 * {@code requiresApproval: true} in the response. So a single senior moderator issued a permanent ban, the ban
 * took effect in that request, and the "second approver" was somebody agreeing afterwards with something already
 * done. There was no path by which the second person could refuse, because there was nothing left to refuse.
 *
 * <p>{@code TODO.md} recorded it precisely: "the ban applies and waits for a confirmation nothing can give".
 *
 * <h2>Why these assertions and not an end-to-end suite</h2>
 * The property is a <b>negative</b> one — that something does <em>not</em> happen at decide time — and negatives
 * are exactly what an HTTP suite is worst at. A smoke test would see a {@code 200} either way, and to observe
 * the difference it would have to check the target account's state, which is one more read that can be wrong in
 * the same direction. Here the collaborator is a mock and "enforcement was not applied" is directly observable.
 */
class TwoPersonApprovalTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");
    private static final UUID CASE_ID = Uuid7.generate();
    private static final UUID REVIEWER = Uuid7.generate();
    private static final UUID SECOND_REVIEWER = Uuid7.generate();
    private static final UUID SUBJECT = Uuid7.generate();
    private static final UUID LOCK = Uuid7.generate();

    private final CaseRepository cases = Mockito.mock(CaseRepository.class);
    private final DecisionRepository decisions = Mockito.mock(DecisionRepository.class);
    private final EnforcementService enforcement = Mockito.mock(EnforcementService.class);
    private final DecisionService.ModerationAuditPort audit =
            Mockito.mock(DecisionService.ModerationAuditPort.class);

    private final com.nexora.identity.api.CurrentRoleAuthority currentRoles =
            Mockito.mock(com.nexora.identity.api.CurrentRoleAuthority.class);
    private final CaseService.WellbeingOptOutRepositoryPort wellbeing =
            Mockito.mock(CaseService.WellbeingOptOutRepositoryPort.class);

    private final DecisionService service = new DecisionService(
            cases, decisions, enforcement, audit, Clock.fixed(NOW, ZoneOffset.UTC), () -> false, Mockito.mock(com.nexora.communities.api.CommunityAccess.class), currentRoles, wellbeing);

    private CaseEntity moderationCase;

    @BeforeEach
    void setUp() {
        when(currentRoles.lockCurrentRole(any(), any())).thenReturn(true);
        when(currentRoles.hasCurrentRole(any(), any())).thenReturn(true);
        when(wellbeing.activeCategoriesFor(any(), any())).thenReturn(Set.of());
        moderationCase = Mockito.mock(CaseEntity.class);
        when(moderationCase.getId()).thenReturn(CASE_ID);
        when(moderationCase.getAssigneeId()).thenReturn(REVIEWER);
        when(moderationCase.getSubjectUserId()).thenReturn(SUBJECT);
        when(moderationCase.holdsLock(LOCK, REVIEWER, NOW)).thenReturn(true);
        when(moderationCase.getReason()).thenReturn(ReportReason.HARASSMENT_OR_BULLYING);
        when(moderationCase.getQueueName()).thenReturn("SEV_HIGH");
        when(moderationCase.getSeverity()).thenReturn(4);
        when(moderationCase.getPolicyVersion()).thenReturn(1);
        when(cases.findByIdForUpdate(CASE_ID)).thenReturn(Optional.of(moderationCase));
        when(cases.findById(CASE_ID)).thenReturn(Optional.of(moderationCase));

        when(enforcement.apply(any(), any(), any())).thenReturn(new EnforcementService.Applied(
                List.of("REMOVED"), List.<String>of(), Uuid7.generate(), Uuid7.generate()));
    }

    @Nested
    @DisplayName("a permanent ban")
    class PermanentBan {

        /** The assertion this file exists for. */
        @Test
        @DisplayName("is not enforced when it is decided")
        void isNotEnforcedAtDecideTime() {
            DecisionService.Outcome outcome = service.decide(senior(REVIEWER), CASE_ID,
                    command("PERMANENT_BAN"));

            verify(enforcement, never()).apply(any(), any(), any());
            assertThat(outcome.awaitingConfirmation())
                    .as("the response must say why nothing happened")
                    .isTrue();
        }

        /**
         * And the response does not describe consequences that have not occurred.
         *
         * <p>Reporting the labels the action <em>would</em> apply is the tempting shape — it makes the console
         * look complete — and it is the reason a reviewer would believe the ban had landed.
         */
        @Test
        @DisplayName("reports no labels, no restrictions and no strike until it is approved")
        void reportsNoConsequencesUntilApproved() {
            DecisionService.Outcome outcome = service.decide(senior(REVIEWER), CASE_ID,
                    command("PERMANENT_BAN"));

            assertThat(outcome.labelsApplied()).isEmpty();
            assertThat(outcome.restrictionsApplied()).isEmpty();
            assertThat(outcome.strikeIssued()).isFalse();
        }

        /** The decision is still recorded and audited — it is the consequence that waits, not the record. */
        @Test
        @DisplayName("is still written and audited, so the queue and the trail both see it")
        void isStillRecordedAndAudited() {
            service.decide(senior(REVIEWER), CASE_ID, command("PERMANENT_BAN"));

            verify(decisions).save(any(DecisionEntity.class));
            verify(audit).recordDecision(any(), any(), any());
            verify(moderationCase).markDecided(NOW);
        }

        @Test
        @DisplayName("is enforced when a second senior reviewer confirms it")
        void isEnforcedOnConfirmation() {
            DecisionEntity decision = pendingBan();
            when(decisions.findByIdForUpdate(decision.getId())).thenReturn(Optional.of(decision));

            service.confirm(senior(SECOND_REVIEWER), decision.getId());

            verify(enforcement).apply(any(), any(), any());
            verify(audit).recordConfirmation(any(), any());
        }

        /**
         * Enforcement runs once, not once per confirmation.
         *
         * <p>The {@code isConfirmed()} early return was written to make a double-click harmless when it only
         * guarded a row. Now that enforcement hangs off it, a second application would mean two strikes for one
         * decision — so the idempotency is load-bearing and this is what pins it.
         */
        @Test
        @DisplayName("is enforced exactly once across repeated confirmations")
        void isEnforcedExactlyOnce() {
            DecisionEntity decision = pendingBan();
            when(decisions.findByIdForUpdate(decision.getId())).thenReturn(Optional.of(decision));

            service.confirm(senior(SECOND_REVIEWER), decision.getId());
            service.confirm(senior(SECOND_REVIEWER), decision.getId());
            service.confirm(senior(Uuid7.generate()), decision.getId());

            verify(enforcement, times(1)).apply(any(), any(), any());
        }
    }

    @Test
    void reporterWithAValidClaimCannotDecideTheirOwnReport() {
        when(cases.hasReporterConflict(CASE_ID, REVIEWER)).thenReturn(true);
        assertThatThrownBy(() -> service.decide(senior(REVIEWER), CASE_ID, command("WARNING")))
                .isInstanceOf(NexoraException.class);
        verify(decisions, never()).save(any());
        verify(enforcement, never()).apply(any(), any(), any());
    }

    @Test
    void reversedDecisionCannotBeConfirmed() {
        DecisionEntity decision = pendingBan();
        decision.reverse(Uuid7.generate(), NOW);
        when(decisions.findByIdForUpdate(decision.getId())).thenReturn(Optional.of(decision));

        assertThatThrownBy(() -> service.confirm(senior(SECOND_REVIEWER), decision.getId()))
                .isInstanceOf(NexoraException.class);
        verify(enforcement, never()).apply(any(), any(), any());
        verify(decisions, never()).save(any());
    }

    @Test
    void nonSevereDecisionCannotBeConfirmedAgain() {
        DecisionEntity decision = new DecisionEntity(Uuid7.generate(), CASE_ID, REVIEWER,
                DecisionEntity.Action.WARNING, 1, "harassment.targeted-abuse",
                "Synthetic already-applied warning.", null, 1, SUBJECT, null, NOW);
        when(decisions.findByIdForUpdate(decision.getId())).thenReturn(Optional.of(decision));

        assertThatThrownBy(() -> service.confirm(senior(SECOND_REVIEWER), decision.getId()))
                .isInstanceOf(NexoraException.class);
        verify(enforcement, never()).apply(any(), any(), any());
        verify(decisions, never()).save(any());
    }

    @Nested
    @DisplayName("who may approve")
    class WhoMayApprove {

        /** The decider cannot approve their own decision, which is the whole point. */
        @Test
        void notTheDecider() {
            DecisionEntity decision = pendingBan();
            when(decisions.findByIdForUpdate(decision.getId())).thenReturn(Optional.of(decision));

            assertThatThrownBy(() -> service.confirm(senior(REVIEWER), decision.getId()))
                    .isInstanceOf(NexoraException.class);
            verify(enforcement, never()).apply(any(), any(), any());
        }

        /**
         * Nor the subject.
         *
         * <p>The decider check does not cover this: nothing stops the account being banned from holding a senior
         * role, and a self-approved ban is the same collapse of the control from the other direction.
         */
        @Test
        void notTheSubject() {
            DecisionEntity decision = pendingBan();
            when(decisions.findByIdForUpdate(decision.getId())).thenReturn(Optional.of(decision));

            assertThatThrownBy(() -> service.confirm(senior(SUBJECT), decision.getId()))
                    .isInstanceOf(NexoraException.class);
            verify(enforcement, never()).apply(any(), any(), any());
        }

        /** And not somebody without a senior role, even though they reached the endpoint. */
        @Test
        void notAPlainModerator() {
            DecisionEntity decision = pendingBan();
            when(decisions.findByIdForUpdate(decision.getId())).thenReturn(Optional.of(decision));

            assertThatThrownBy(() -> service.confirm(moderator(SECOND_REVIEWER), decision.getId()))
                    .isInstanceOf(NexoraException.class);
            verify(enforcement, never()).apply(any(), any(), any());
        }
    }

    @Nested
    @DisplayName("every lesser action")
    class LesserActions {

        /**
         * Still applies immediately, and this is what makes the deferral safe.
         *
         * <p>If removal waited for a second person too, deferring the ban would be a real safety regression:
         * harassing content would stay up until two reviewers were available. It does not — only the permanent,
         * unappealable part waits.
         */
        @Test
        @DisplayName("is enforced at decide time, so nothing harmful waits for a second reviewer")
        void areEnforcedAtDecideTime() {
            // A duration is supplied throughout: requireDurationIfNeeded only demands one for the time-boxed
            // actions and passes it through untouched for the rest, so one command shape covers all four.
            for (String action : new String[]{
                    "CONTENT_REMOVAL", "CONTENT_REACH_LIMIT", "WARNING", "TEMPORARY_SUSPENSION"}) {
                Mockito.clearInvocations(enforcement);

                DecisionService.Outcome outcome = service.decide(senior(REVIEWER), CASE_ID,
                        command(action, 3600));

                verify(enforcement).apply(any(), any(), any());
                assertThat(outcome.awaitingConfirmation()).as("%s", action).isFalse();
            }
        }
    }

    // ------------------------------------------------------------------ fixtures

    private static DecisionService.Command command(String action) {
        return command(action, null);
    }

    private static DecisionService.Command command(String action, Integer durationSeconds) {
        return new DecisionService.Command(
                action,
                LOCK,
                // Long enough to clear MIN_POLICY_RULE_LENGTH, and shaped like a real rule reference.
                "harassment.targeted-abuse",
                "Reviewed the reported thread and the account's prior strikes.",
                durationSeconds,
                null,
                null);
    }

    /** A decided-but-unconfirmed permanent ban, which is the state decide() now leaves behind. */
    private static DecisionEntity pendingBan() {
        return new DecisionEntity(
                Uuid7.generate(),
                CASE_ID,
                REVIEWER,
                DecisionEntity.Action.PERMANENT_BAN,
                1,
                "harassment.targeted-abuse",
                "Reviewed the reported thread and the account's prior strikes.",
                null,
                4,
                SUBJECT,
                null,
                NOW);
    }

    private static NexoraPrincipal senior(UUID userId) {
        return principal(userId, Role.SENIOR_MODERATOR);
    }

    private static NexoraPrincipal moderator(UUID userId) {
        return principal(userId, Role.MODERATOR);
    }

    private static NexoraPrincipal principal(UUID userId, Role role) {
        return new NexoraPrincipal(
                userId,
                Uuid7.generate(),
                Set.of(role),
                // Every permission the actions under test require, so authorization is never the reason a case
                // below refuses — these tests are about the approval gate, not about RBAC. `requirePermissionFor`
                // checks a per-action permission on top of the severe one, so a ban needs both
                // MODERATION_DECISION_CREATE_SEVERE and MODERATION_USER_BAN.
                Set.of(Permission.MODERATION_DECISION_CREATE,
                        Permission.MODERATION_DECISION_CREATE_SEVERE,
                        Permission.MODERATION_USER_BAN,
                        Permission.MODERATION_USER_SUSPEND,
                        Permission.MODERATION_CONTENT_REMOVE),
                NexoraPrincipal.AccountState.ACTIVE,
                NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS,
                Set.of("password", "totp"),
                null,
                null,
                "en", null);
    }
}
