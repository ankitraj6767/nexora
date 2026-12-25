package com.nexora.users.web;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.users.domain.OnboardingService;
import com.nexora.users.domain.OnboardingState;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import java.time.Instant;
import java.util.List;

/**
 * Resumable optional onboarding for the authenticated account only. A NOT_STARTED response is not an
 * instruction to interrupt an existing user's login, nor is the guide an authorization/verification gate.
 */
@RestController
@RequestMapping("/api/v1/users/me/onboarding")
public class OnboardingController {
    private final OnboardingService onboarding;

    public OnboardingController(OnboardingService onboarding) { this.onboarding = onboarding; }

    @GetMapping
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public OnboardingView onboardingState() {
        return OnboardingView.of(onboarding.read(CurrentPrincipal.require().userId()), false);
    }

    @PostMapping("/start")
    @RequiresPermission(Permission.USERS_PROFILE_WRITE_OWN)
    public OnboardingView startOnboarding() {
        return OnboardingView.of(onboarding.start(CurrentPrincipal.require().userId()), false);
    }

    @PostMapping("/steps/{step}")
    @RequiresPermission(Permission.USERS_PROFILE_WRITE_OWN)
    public OnboardingView recordOnboardingStep(@PathVariable("step") int step,
                                               @Valid @RequestBody OnboardingStepRequest request) {
        return OnboardingView.of(onboarding.record(CurrentPrincipal.require().userId(), step, request.skipped()), false);
    }

    @PostMapping("/complete")
    @RequiresPermission(Permission.USERS_PROFILE_WRITE_OWN)
    public OnboardingView completeOnboarding() {
        var completion = onboarding.complete(CurrentPrincipal.require().userId());
        return OnboardingView.of(completion.state(), completion.newlyCompleted());
    }

    public record OnboardingStepRequest(@NotNull Boolean skipped) {}

    /** currentStep is a canonical hint; clients with a different screen order consult the step receipts. */
    @JsonInclude(JsonInclude.Include.ALWAYS)
    public record OnboardingView(OnboardingState.Status state, int currentStep, List<Integer> completedSteps,
                                 List<Integer> skippedSteps, Instant startedAt, Instant completedAt,
                                 boolean newlyCompleted) {
        static OnboardingView of(OnboardingState value, boolean newlyCompleted) {
            return new OnboardingView(value.status(), value.currentStep(), value.completedSteps(), value.skippedSteps(),
                    value.startedAt(), value.completedAt(), newlyCompleted);
        }
    }
}
