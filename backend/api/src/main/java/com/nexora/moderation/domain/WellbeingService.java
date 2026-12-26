package com.nexora.moderation.domain;

import com.nexora.moderation.infrastructure.WellbeingOptOutStore;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** A reviewer's own category preferences, never manager-facing or an audit/performance signal. */
@Service
public class WellbeingService {
    public enum Category {
        CHILD_SAFETY, GRAPHIC_VIOLENCE, NON_CONSENSUAL_INTIMATE_IMAGERY, ANIMAL_ABUSE,
        SELF_HARM_OR_SUICIDE, TERRORISM_OR_VIOLENT_EXTREMISM
    }

    private final WellbeingOptOutStore store;
    private final Clock clock;

    public WellbeingService(WellbeingOptOutStore store, Clock clock) {
        this.store = store;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public List<PreferenceView> own(NexoraPrincipal reviewer) {
        requireOwn(reviewer);
        return store.ownActive(reviewer.userId(), clock.instant()).stream()
                .map(WellbeingService::view).toList();
    }

    /** Indefinite is the only newly offered choice. Existing active temporary preferences stay intact. */
    @Transactional
    public PreferenceView optOut(NexoraPrincipal reviewer, Category category) {
        requireOwn(reviewer);
        requireCategory(category);
        store.lockReviewer(reviewer.userId());
        return view(store.optOut(reviewer.userId(), category.name(), null, clock.instant()));
    }

    /** Removal explicitly names the current preference generation; no stale retry can remove a later opt-out. */
    @Transactional
    public void optIn(NexoraPrincipal reviewer, Category category, UUID preferenceId) {
        requireOwn(reviewer);
        requireCategory(category);
        if (preferenceId == null) {
            throw NexoraException.validation("preferenceId", "REQUIRED", "Choose the current preference to remove.");
        }
        store.lockReviewer(reviewer.userId());
        if (!store.optIn(reviewer.userId(), category.name(), preferenceId, clock.instant())) {
            throw NexoraException.conflict(ErrorCode.CONFLICT);
        }
    }

    private static void requireOwn(NexoraPrincipal reviewer) {
        if (reviewer == null || reviewer.isAnonymous()
                || !reviewer.hasPermission(Permission.MODERATION_WELLBEING_OPTOUT_OWN)) {
            throw NexoraException.forbidden(ErrorCode.FORBIDDEN);
        }
    }

    private static void requireCategory(Category category) {
        if (category == null) {
            throw NexoraException.validation("category", "REQUIRED", "Choose a wellbeing category.");
        }
    }

    private static PreferenceView view(WellbeingOptOutStore.Preference pref) {
        // Existing stored categories are not converted to a different preference if unknown.
        return new PreferenceView(pref.preferenceId(), Category.valueOf(pref.category()), pref.expiresAt());
    }

    public record PreferenceView(UUID preferenceId, Category category,
                                 @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.ALWAYS)
                                 @io.swagger.v3.oas.annotations.media.Schema(nullable = true) Instant expiresAt) {}
}
