package com.nexora.users.domain;

import java.time.Instant;
import java.util.List;
import java.util.stream.IntStream;

/**
 * A receipt of the optional guide, not proof that account identity or verification requirements were met.
 * Step numbers are the stable USER_FLOWS vocabulary, not a particular client's screen order.
 */
public record OnboardingState(int currentStep, List<Integer> completedSteps, List<Integer> skippedSteps,
                              Instant startedAt, Instant completedAt) {
    public OnboardingState {
        completedSteps = List.copyOf(completedSteps);
        skippedSteps = List.copyOf(skippedSteps);
    }

    public static OnboardingState notStarted() {
        return new OnboardingState(1, List.of(), List.of(), null, null);
    }

    public static boolean guideStep(int step) {
        return step == 1 || step >= 4 && step <= 15;
    }

    /** Signup (2) and verification (3) take place outside the guide. */
    public static int nextStep(List<Integer> completed, List<Integer> skipped) {
        return IntStream.rangeClosed(1, 15).filter(OnboardingState::guideStep)
                .filter(step -> !completed.contains(step) && !skipped.contains(step))
                .findFirst().orElse(15);
    }

    public Status status() {
        return completedAt != null ? Status.COMPLETED : startedAt != null ? Status.IN_PROGRESS : Status.NOT_STARTED;
    }

    public enum Status { NOT_STARTED, IN_PROGRESS, COMPLETED }
}
