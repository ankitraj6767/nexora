package com.nexora.users.domain;

import com.nexora.platform.error.NexoraException;
import com.nexora.users.infrastructure.OnboardingStore;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.ArrayList;
import java.util.UUID;

/** Own-account optional guide receipts. Explicit transitions only; reading never starts onboarding. */
@Service
public class OnboardingService {
    private final OnboardingStore store;

    public OnboardingService(OnboardingStore store) { this.store = store; }

    @Transactional
    public OnboardingState read(UUID owner) {
        // Primary read: a second device must observe an already committed completion.
        return store.find(owner).orElseGet(OnboardingState::notStarted);
    }

    @Transactional
    public OnboardingState start(UUID owner) {
        return store.lockOrStart(owner);
    }

    @Transactional
    public OnboardingState record(UUID owner, int step, boolean skipped) {
        if (!OnboardingState.guideStep(step)) {
            throw NexoraException.validation("step", "INVALID_STEP", "Choose a step in the optional onboarding guide.");
        }
        OnboardingState before = store.lockOrStart(owner);
        if (before.completedAt() != null || before.completedSteps().contains(step)
                || skipped && before.skippedSteps().contains(step)) {
            return before;
        }
        var completed = new ArrayList<>(before.completedSteps());
        var skippedSteps = new ArrayList<>(before.skippedSteps());
        if (skipped) {
            skippedSteps.add(step);
        } else {
            completed.add(step);
            skippedSteps.remove(Integer.valueOf(step));
        }
        int next = OnboardingState.nextStep(completed, skippedSteps);
        return store.record(owner, step, skipped, next);
    }

    @Transactional
    public Completion complete(UUID owner) {
        OnboardingState before = store.lockOrStart(owner);
        // An explicit Finish is the only completion transition. Do not fabricate omitted step receipts
        // or a consent-gated analytics event. The client may report an honest event on this receipt.
        return before.completedAt() != null ? new Completion(before, false)
                : new Completion(store.complete(owner), true);
    }

    public record Completion(OnboardingState state, boolean newlyCompleted) {}
}
