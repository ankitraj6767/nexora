package com.nexora.admin.infrastructure;

import com.nexora.platform.account.AccountErasure;
import com.nexora.platform.persistence.TableEraser;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Erases which announcements an account dismissed.
 *
 * <p>{@code admin_announcement} itself names only the staff member who wrote it and is kept: what the platform told
 * people is part of the record, and the author column is staff attribution like the audit log's.
 */
@Component
public class AdminAccountErasure implements AccountErasure {

    private final TableEraser eraser;

    public AdminAccountErasure(TableEraser eraser) {
        this.eraser = eraser;
    }

    @Override
    public String participantName() {
        return "admin";
    }

    @Override
    public int order() {
        return ORDER_SETTINGS;
    }

    @Override
    public Set<String> tablesCovered() {
        // admin_incident (V1070) names only the staff who opened and last updated it: attribution, kept.
        return Set.of("admin_announcement_dismissal", "admin_announcement", "admin_staff_invitation",
                "admin_staff_disablement", "admin_incident");
    }

    @Override
    @Transactional
    public Result erase(UUID userId) {
        // Invitations the account accepted and its own disablement history go; invitations and disablements it
        // performed as staff are attribution, kept like the audit log's actor column. An invitation stores no
        // address, only its hash, so nothing else about the invitee remains.
        return Result.of(eraser.eraseBy("admin_announcement_dismissal", "user_id", userId)
                + eraser.eraseBy("admin_staff_invitation", "accepted_user_id", userId)
                + eraser.eraseBy("admin_staff_disablement", "user_id", userId));
    }
}
