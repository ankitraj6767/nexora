package com.nexora.identity.infrastructure;

import com.nexora.platform.persistence.TableEraser;
import com.nexora.platform.account.AccountErasure;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Erases contact details and role grants.
 *
 * <h2>This participant does not delete {@code identity_user}</h2>
 * The account row and the tombstone that replaces it are written by {@code AccountTombstoneWriter}, which the saga
 * calls after every participant has finished. The reason is that the tombstone records what was retained, and the
 * retention list is only complete once the last participant has reported — so a tombstone written here would be a
 * record of the deletion that could not describe it.
 *
 * <p>The practical consequence is that this participant erases the rows that are personal data in their own right
 * (addresses, phone numbers, role grants) and leaves the row that is the account's existence for the sealing step.
 *
 * <h2>The signup attempt is unlinked rather than deleted</h2>
 * {@code identity_signup_attempt} holds the IP, hashed device id and email domain a registration came from. That is
 * the raw material for detecting mass registration and ban evasion, and it does not identify the person once
 * {@code user_id} is cleared — an IP and a device hash with no account attached is exactly the shape the abuse
 * detection wants.
 *
 * <p>Deleting the row instead would mean that anybody who registered a hundred accounts could erase the evidence by
 * deleting them, which turns the erasure right into an abuse tool. Clearing the link satisfies the erasure — nothing
 * remaining points at the person — while keeping the signal.
 */
@Component
public class IdentityAccountErasure implements AccountErasure {

    private final TableEraser eraser;

    public IdentityAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "identity";
    }

    @Override
    public int order() {
        return ORDER_IDENTITY;
    }

    @Override
    public Set<String> tablesCovered() {
        // identity_user and identity_user_tombstone are declared here even though the sealing step writes them,
        // because this is the module that covers them and the coverage audit reports per table, not per method.
        return Set.of(
                "identity_email",
                "identity_phone",
                "identity_user_role",
                "identity_handle_history",
                "identity_signup_attempt",
                "identity_user",
                "identity_user_tombstone");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        int removed = 0;

        // All three cascade from identity_user, so the sealing step would take them anyway. Deleted explicitly
        // because "the FK will handle it" is a claim that stops being true the moment somebody changes the FK,
        // and contact details are the rows least acceptable to leave behind.
        removed += eraser.eraseBy("identity_email", "user_id", userId);
        removed += eraser.eraseBy("identity_phone", "user_id", userId);
        removed += eraser.eraseBy("identity_user_role", "user_id", userId);
        removed += eraser.eraseBy("identity_handle_history", "user_id", userId);

        // Unlinked, not deleted. See the class comment.
        removed += eraser.nullifyBy("identity_signup_attempt", "user_id", userId);

        return Result.of(removed);
    }
}
