package com.nexora.admin.domain;

import com.nexora.platform.security.Role;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.UUID;

import static com.nexora.admin.domain.ApprovalService.approverRefusal;
import static org.assertj.core.api.Assertions.assertThat;

/** The two-person rules ({@link ApprovalService#approverRefusal}) and which grants need them. */
class ApprovalRulesTest {

    private static final Instant NOW = Instant.parse("2025-01-01T12:00:00Z");
    private static final Instant LIVE = NOW.plusSeconds(3600);

    private final UUID requester = UUID.randomUUID();
    private final UUID approver = UUID.randomUUID();
    private final UUID target = UUID.randomUUID();

    @Test
    void theRequesterCannotApproveTheirOwnRequest() {
        assertThat(approverRefusal(requester, requester, target, "PENDING", LIVE, NOW, true, Role.SUPER_ADMIN,
                Role.ADMIN)).isEqualTo(ApprovalService.Refusal.SAME_PERSON);
    }

    @Test
    void theTargetCannotApproveTheirOwnPromotion() {
        assertThat(approverRefusal(requester, target, target, "PENDING", LIVE, NOW, true, Role.SUPER_ADMIN,
                Role.ADMIN)).isEqualTo(ApprovalService.Refusal.APPROVER_IS_TARGET);
    }

    @Test
    void aRequestOlderThanItsWindowCannotBeApproved() {
        assertThat(approverRefusal(requester, approver, target, "PENDING", NOW, NOW, true, Role.SUPER_ADMIN,
                Role.ADMIN)).isEqualTo(ApprovalService.Refusal.EXPIRED);
        assertThat(ApprovalService.REQUEST_TTL.toHours()).isEqualTo(24);
    }

    @Test
    void aDecidedRequestCannotBeDecidedAgain() {
        assertThat(approverRefusal(requester, approver, target, "APPROVED", LIVE, NOW, true, Role.SUPER_ADMIN,
                Role.ADMIN)).isEqualTo(ApprovalService.Refusal.NOT_PENDING);
    }

    @Test
    void nobodyApprovesWhatTheyCouldNotDoThemselves() {
        assertThat(approverRefusal(requester, approver, target, "PENDING", LIVE, NOW, false,
                Role.TRUST_SAFETY_ADMIN, null)).isEqualTo(ApprovalService.Refusal.LACKS_ACTION_PERMISSION);
        // An ADMIN (rank 50) approving an ADMIN grant is at, not above, the ceiling.
        assertThat(approverRefusal(requester, approver, target, "PENDING", LIVE, NOW, true, Role.ADMIN,
                Role.ADMIN)).isEqualTo(ApprovalService.Refusal.ABOVE_CEILING);
        assertThat(approverRefusal(requester, approver, target, "PENDING", LIVE, NOW, true, Role.ADMIN,
                Role.SUPER_ADMIN)).isEqualTo(ApprovalService.Refusal.ABOVE_CEILING);
    }

    @Test
    void aDifferentQualifiedPersonMayApprove() {
        assertThat(approverRefusal(requester, approver, target, "PENDING", LIVE, NOW, true, Role.ADMIN,
                Role.TRUST_SAFETY_ADMIN)).isNull();
        assertThat(approverRefusal(requester, approver, target, "PENDING", LIVE, NOW, true, Role.SUPER_ADMIN,
                Role.SUPER_ADMIN)).as("SUPER_ADMIN needs two SUPER_ADMINs").isNull();
        assertThat(approverRefusal(requester, approver, target, "PENDING", LIVE, NOW, true,
                Role.TRUST_SAFETY_ADMIN, null)).as("a ban").isNull();
    }

    @Test
    void onlyThePrivilegedRolesNeedASecondPerson() {
        assertThat(ApprovalService.requiresApproval(Role.TRUST_SAFETY_ADMIN)).isTrue();
        assertThat(ApprovalService.requiresApproval(Role.ADMIN)).isTrue();
        assertThat(ApprovalService.requiresApproval(Role.SUPER_ADMIN)).isTrue();
        assertThat(ApprovalService.requiresApproval(Role.MODERATOR)).isFalse();
        assertThat(ApprovalService.requiresApproval(Role.OPERATIONS_ADMIN)).isFalse();
    }
}
