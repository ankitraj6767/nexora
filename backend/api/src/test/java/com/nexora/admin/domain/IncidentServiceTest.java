package com.nexora.admin.domain;

import com.nexora.admin.infrastructure.IncidentStore;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.pagination.SignedCursor;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.audit.AuditRecorder;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.Mockito;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@DisplayName("system incident log")
class IncidentServiceTest {

    private static final Instant NOW = Instant.parse("2026-09-18T14:00:00Z");
    private static final Instant STARTED = NOW.minus(Duration.ofHours(1));
    private static final UUID ACTOR = UUID.fromString("018f5b7c-0000-7000-8000-0000000000aa");
    private static final UUID ID = UUID.fromString("018f5b7c-0000-7000-8000-0000000000bb");

    private static IncidentStore.Row row(String status, Instant mitigated, Instant resolved) {
        return new IncidentStore.Row(ID, "Feed timeouts", "SEV2", status, STARTED, mitigated, resolved, "notes",
                "RB-01", ACTOR, STARTED, ACTOR, STARTED);
    }

    private static IncidentService.Patch status(String status) {
        return new IncidentService.Patch(null, null, status, null, null, null, false);
    }

    @Nested
    @DisplayName("the lifecycle stamps and clears its own timestamps")
    class Lifecycle {

        @Test
        @DisplayName("OPEN → MITIGATED stamps mitigatedAt once")
        void mitigate() {
            IncidentStore.Row mitigated = IncidentService.apply(row("OPEN", null, null), status("mitigated"), ACTOR,
                    NOW);
            assertThat(mitigated.status()).isEqualTo("MITIGATED");
            assertThat(mitigated.mitigatedAt()).isEqualTo(NOW);
            assertThat(mitigated.resolvedAt()).isNull();

            IncidentStore.Row again = IncidentService.apply(mitigated, status("MITIGATED"), ACTOR,
                    NOW.plusSeconds(600));
            assertThat(again.mitigatedAt()).isEqualTo(NOW);
        }

        @Test
        @DisplayName("straight to RESOLVED stamps both, keeping an earlier mitigation")
        void resolve() {
            IncidentStore.Row direct = IncidentService.apply(row("OPEN", null, null), status("RESOLVED"), ACTOR, NOW);
            assertThat(direct.mitigatedAt()).isEqualTo(NOW);
            assertThat(direct.resolvedAt()).isEqualTo(NOW);

            Instant mitigatedEarlier = NOW.minusSeconds(900);
            IncidentStore.Row later = IncidentService.apply(row("MITIGATED", mitigatedEarlier, null),
                    status("RESOLVED"), ACTOR, NOW);
            assertThat(later.mitigatedAt()).isEqualTo(mitigatedEarlier);
            assertThat(later.resolvedAt()).isEqualTo(NOW);
        }

        @Test
        @DisplayName("re-opening a resolved incident clears resolvedAt; back to OPEN clears mitigation too")
        void reopen() {
            IncidentStore.Row resolved = row("RESOLVED", NOW.minusSeconds(900), NOW.minusSeconds(300));
            IncidentStore.Row relapsed = IncidentService.apply(resolved, status("MITIGATED"), ACTOR, NOW);
            assertThat(relapsed.resolvedAt()).isNull();
            assertThat(relapsed.mitigatedAt()).isEqualTo(NOW.minusSeconds(900));

            IncidentStore.Row open = IncidentService.apply(resolved, status("OPEN"), ACTOR, NOW);
            assertThat(open.resolvedAt()).isNull();
            assertThat(open.mitigatedAt()).isNull();
        }

        @Test
        @DisplayName("a start time in the future, or after the mitigation, is refused")
        void startTime() {
            assertThatThrownBy(() -> IncidentService.apply(row("OPEN", null, null),
                    new IncidentService.Patch(null, null, null, NOW.plus(Duration.ofHours(1)), null, null, false),
                    ACTOR, NOW)).isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> IncidentService.apply(row("MITIGATED", STARTED.plusSeconds(60), null),
                    new IncidentService.Patch(null, null, null, STARTED.plusSeconds(120), null, null, false),
                    ACTOR, NOW)).isInstanceOf(NexoraException.class);
        }

        @Test
        @DisplayName("unknown severity or status, and a malformed runbook id, are refused; a runbook can be cleared")
        void validation() {
            IncidentStore.Row open = row("OPEN", null, null);
            assertThatThrownBy(() -> IncidentService.apply(open,
                    new IncidentService.Patch(null, "SEV5", null, null, null, null, false), ACTOR, NOW))
                    .isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> IncidentService.apply(open, status("CLOSED"), ACTOR, NOW))
                    .isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> IncidentService.runbook("runbook-7")).isInstanceOf(NexoraException.class);
            assertThat(IncidentService.runbook(" rb-07 ")).isEqualTo("RB-07");
            assertThat(IncidentService.runbook(" ")).isNull();
            assertThat(IncidentService.apply(open,
                    new IncidentService.Patch(null, null, null, null, null, null, true), ACTOR, NOW).runbookId())
                    .isNull();
        }
    }

    @Nested
    @DisplayName("writes")
    class Writes {

        private final IncidentStore store = Mockito.mock(IncidentStore.class);
        private final AuditRecorder audit = Mockito.mock(AuditRecorder.class);
        private final IncidentService service = new IncidentService(store, audit, Mockito.mock(SignedCursor.class),
                Clock.fixed(NOW, ZoneOffset.UTC));
        private final NexoraPrincipal actor = new NexoraPrincipal(ACTOR, null, Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T2,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, null, null);

        @Test
        @DisplayName("opening is audited and starts OPEN")
        void create() {
            IncidentService.View view = service.create(actor,
                    new IncidentService.Draft(" Login failures ", "sev1", null, null, "RB-11"));
            assertThat(view.status()).isEqualTo("OPEN");
            assertThat(view.severity()).isEqualTo("SEV1");
            assertThat(view.title()).isEqualTo("Login failures");
            assertThat(view.startedAt()).isEqualTo(NOW);
            ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
            verify(audit).record(entry.capture());
            assertThat(entry.getValue().action()).isEqualTo("admin.incident.opened");
            assertThat(entry.getValue().targetType()).isEqualTo("INCIDENT");
        }

        @Test
        @DisplayName("a transition is audited with before and after; a no-op writes nothing")
        void update() {
            when(store.findForUpdate(ID)).thenReturn(Optional.of(row("OPEN", null, null)));
            service.update(actor, ID, status("RESOLVED"));
            ArgumentCaptor<AuditRecorder.Entry> entry = ArgumentCaptor.forClass(AuditRecorder.Entry.class);
            verify(audit).record(entry.capture());
            assertThat(entry.getValue().action()).isEqualTo("admin.incident.resolved");
            assertThat(entry.getValue().before()).containsEntry("status", "OPEN");
            assertThat(entry.getValue().after()).containsEntry("status", "RESOLVED");

            Mockito.reset(store, audit);
            when(store.findForUpdate(ID)).thenReturn(Optional.of(row("OPEN", null, null)));
            service.update(actor, ID, status("OPEN"));
            verify(store, never()).update(any());
            verify(audit, never()).record(any());
        }

        @Test
        @DisplayName("the summary counts unresolved incidents with every severity present")
        void summary() {
            when(store.unresolvedCounts()).thenReturn(Map.of(
                    "OPEN", Map.of("SEV1", 1L, "SEV3", 2L),
                    "MITIGATED", Map.of("SEV3", 1L)));
            IncidentService.Summary summary = service.summary();
            assertThat(summary.open()).isEqualTo(3);
            assertThat(summary.mitigated()).isEqualTo(1);
            assertThat(summary.bySeverity()).containsExactlyInAnyOrderEntriesOf(
                    Map.of("SEV1", 1L, "SEV2", 0L, "SEV3", 3L, "SEV4", 0L));
        }
    }
}
