package com.nexora.featureflags.domain;

import com.nexora.featureflags.api.FlagAutomation;
import com.nexora.featureflags.api.FlagDefinition;
import com.nexora.featureflags.api.FlagType;
import com.nexora.platform.security.audit.AuditRecorder;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** The guardrail's off switch: off only, audited as the system actor, never a kill switch. */
class FlagAutomationServiceTest {

    private static final String KEY = "feed.personalised-ranking";

    private final FeatureFlagService flags = mock(FeatureFlagService.class);
    private final AuditRecorder audit = mock(AuditRecorder.class);
    private final FlagAutomationService automation = new FlagAutomationService(flags, audit);

    private static FlagDefinition experiment(boolean enabled) {
        return new FlagDefinition(KEY, FlagType.EXPERIMENT, enabled, 40, false, List.of());
    }

    @Test
    @DisplayName("turns an enabled flag off, keeps its percentage, audits as the system actor, invalidates the cache")
    void disables() {
        when(flags.definition(KEY)).thenReturn(Optional.of(experiment(true)));
        when(flags.updateRollout(KEY, false, 40, null)).thenReturn(true);

        boolean changed = automation.disableAutomatically(KEY, "feed.personalisation.guardrail", "treatment +35%",
                Map.of("treatmentNegative", 350L));

        assertThat(changed).isTrue();
        ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
        InOrder order = inOrder(flags, audit);
        order.verify(flags).updateRollout(KEY, false, 40, null);
        order.verify(audit).record(entry.capture());
        order.verify(flags).invalidate();

        AuditRecorder.Entry recorded = entry.getValue();
        assertThat(recorded.actor().userId()).isEqualTo(UUID.fromString(FlagAutomation.SYSTEM_ACTOR_ID));
        assertThat(recorded.actor().roles()).isEmpty();
        assertThat(recorded.actor().permissions()).isEmpty();
        assertThat(recorded.action()).isEqualTo("featureflags.flag.auto-disabled");
        assertThat(recorded.reason()).startsWith("feed.personalisation.guardrail: ");
        assertThat(recorded.before()).containsEntry("enabled", true);
        assertThat(recorded.after()).containsEntry("enabled", false).containsEntry("rolloutPercent", 40);
    }

    @Test
    @DisplayName("an already-off or missing flag is a no-op, with no audit row")
    void noOp() {
        when(flags.definition(KEY)).thenReturn(Optional.of(experiment(false)));
        assertThat(automation.disableAutomatically(KEY, "r", "x", Map.of())).isFalse();
        when(flags.definition("missing")).thenReturn(Optional.empty());
        assertThat(automation.disableAutomatically("missing", "r", "x", Map.of())).isFalse();

        verify(flags, never()).updateRollout(any(), anyBoolean(), anyInt(), any());
        verify(audit, never()).record(any());
    }

    @Test
    @DisplayName("a kill switch is never pulled by automation")
    void neverAKillSwitch() {
        when(flags.definition("writes.enabled")).thenReturn(Optional.of(
                new FlagDefinition("writes.enabled", FlagType.KILL_SWITCH, true, 100, true, List.of())));

        assertThat(automation.disableAutomatically("writes.enabled", "r", "x", Map.of())).isFalse();
        verify(flags, never()).updateRollout(any(), anyBoolean(), anyInt(), any());
    }

    @Test
    @DisplayName("an audit failure propagates, so the caller's transaction rolls the flag change back")
    void auditFailureFailsTheChange() {
        when(flags.definition(KEY)).thenReturn(Optional.of(experiment(true)));
        when(flags.updateRollout(KEY, false, 40, null)).thenReturn(true);
        doThrow(new IllegalStateException("AUDIT_WRITE_FAILED")).when(audit).record(any());

        assertThatThrownBy(() -> automation.disableAutomatically(KEY, "r", "x", Map.of()))
                .isInstanceOf(IllegalStateException.class);
        verify(flags, never()).invalidate();
    }

    @Test
    @DisplayName("state reads the uncached definition and never throws")
    void state() {
        when(flags.definition(KEY)).thenReturn(Optional.of(experiment(true)));
        assertThat(automation.state(KEY)).contains(new FlagAutomation.FlagState(KEY, "EXPERIMENT", true, 40));

        when(flags.definition("broken")).thenThrow(new IllegalStateException("db"));
        assertThat(automation.state("broken")).isEmpty();
    }
}
