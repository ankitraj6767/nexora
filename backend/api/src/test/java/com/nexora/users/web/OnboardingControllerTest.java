package com.nexora.users.web;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.users.domain.OnboardingService;
import com.nexora.users.domain.OnboardingState;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class OnboardingControllerTest {
    private final UUID owner = UUID.randomUUID();
    private final OnboardingService service = mock(OnboardingService.class);
    private final OnboardingController controller = new OnboardingController(service);

    @AfterEach void clear() { CurrentPrincipal.clear(); }

    @Test void readAndWritesUseOnlyAuthenticatedOwnerAndCompletionReceipt() {
        CurrentPrincipal.set(new NexoraPrincipal(owner, UUID.randomUUID(), Set.of(), Set.of(),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of(), null, null, "en", "IN"));
        when(service.read(owner)).thenReturn(OnboardingState.notStarted());
        assertThat(controller.onboardingState().state()).isEqualTo(OnboardingState.Status.NOT_STARTED);
        verify(service).read(owner);
        Instant start = Instant.parse("2026-12-25T12:00:00Z");
        var progress = new OnboardingState(4, List.of(1), List.of(), start, null);
        when(service.start(owner)).thenReturn(progress);
        assertThat(controller.startOnboarding().newlyCompleted()).isFalse();
        when(service.record(owner, 1, false)).thenReturn(progress);
        assertThat(controller.recordOnboardingStep(1, new OnboardingController.OnboardingStepRequest(false)).completedSteps()).containsExactly(1);
        var done = new OnboardingState(15, List.of(1), List.of(), start, start.plusSeconds(1));
        when(service.complete(owner)).thenReturn(new OnboardingService.Completion(done, true));
        assertThat(controller.completeOnboarding().newlyCompleted()).isTrue();
        verify(service).start(owner);
        verify(service).record(owner, 1, false);
        verify(service).complete(owner);
    }

    @Test void anonymousCallerCannotReadOrMutate() {
        assertThatThrownBy(controller::onboardingState).isInstanceOfSatisfying(NexoraException.class,
                ex -> assertThat(ex.code()).isEqualTo(ErrorCode.UNAUTHENTICATED));
        assertThatThrownBy(controller::startOnboarding).isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> controller.recordOnboardingStep(1, new OnboardingController.OnboardingStepRequest(false)))
                .isInstanceOf(NexoraException.class);
        assertThatThrownBy(controller::completeOnboarding).isInstanceOf(NexoraException.class);
        verifyNoInteractions(service);
    }
}
