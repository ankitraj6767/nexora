package com.nexora.users.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.users.api.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Erases the settings {@code users} owns: notification preferences and onboarding state.
 *
 * <p>Small, but it is the participant this module owes the saga in the same way every other module does. Writing the
 * saga and quietly skipping its own tables would be the specific failure the participant pattern exists to make
 * visible.
 *
 * <h2>{@code privacy_data_request} is deliberately not erased</h2>
 * The deletion request is the record that the deletion happened, what was retained and when the last backup
 * containing the data expires. Erasing it as part of the deletion it is describing would remove the only proof the
 * request was honoured — and it would do so at the exact moment the saga still needs the row to mark itself
 * complete.
 *
 * <p>It is instead pruned by retention: the row and its {@code retention_exceptions} outlive the account by design,
 * are named in the completion notice, and hold no content — a type, a status and two timestamps. Same for
 * {@code privacy_deletion_replay}, which exists precisely so that a restore from an old backup does not resurrect
 * the person we just erased. Erasing the replay register on erasure would be self-defeating in the most literal
 * way available.
 */
@Component
public class UserSettingsAccountErasure implements AccountErasure {

    private final TableEraser eraser;

    public UserSettingsAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "users";
    }

    @Override
    public int order() {
        return ORDER_SETTINGS;
    }

    @Override
    public Set<String> tablesCovered() {
        // privacy_data_request and privacy_deletion_replay are declared even though they are kept, so the
        // coverage audit reports them as considered rather than forgotten. See the class comment.
        return Set.of(
                "users_notification_setting",
                "users_onboarding_state",
                "privacy_data_request",
                "privacy_deletion_replay");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;
        removed += eraser.eraseBy("users_notification_setting", "user_id", userId);
        removed += eraser.eraseBy("users_onboarding_state", "user_id", userId);
        return Result.of(removed);
    }
}
