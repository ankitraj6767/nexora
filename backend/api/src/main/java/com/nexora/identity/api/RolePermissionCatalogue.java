package com.nexora.identity.api;

import com.nexora.platform.security.Role;

import java.util.List;

/**
 * The role → permission table, as data a console can render.
 *
 * <h2>Why this is worth an interface</h2>
 * {@code RolePermissions} is a static table compiled into the application, which is the right place for it:
 * a permission set that can be edited at runtime is a permission set an attacker can edit. But that also
 * means the only way to find out what a role confers is to read the source, and the person who most needs
 * to know is the one deciding whether to grant it.
 *
 * <p>So the table is exposed read-only, gated on {@code admin:permission:read} — which, notably, every
 * staff role holds including {@code SUPPORT} and {@code ANALYST}. Publishing what a role can do is not a
 * disclosure worth restricting: the permission names are in the source, and a reviewer who cannot see the
 * consequence of a grant will approve one they did not intend.
 *
 * <h2>Read-only, structurally</h2>
 * There is no write method and there is nowhere to add one. Changing what a role confers is a code change
 * that goes through review and deploys with an audit trail of its own.
 */
public interface RolePermissionCatalogue {

    /** Every role, with what it confers. Ordered by rank, lowest first. */
    List<RoleDescription> describeAll();

    /**
     * @param rank            the ordering used for grant ceilings. Exposed so a console can show why a
     *                        grant was refused rather than only that it was
     * @param kind            {@code PRODUCT}, {@code STAFF}, {@code BREAK_GLASS} or {@code MACHINE}
     * @param requiresMfa     whether holding this role forces a second factor at sign-in
     * @param requiresWebauthn whether TOTP is insufficient. True for the three roles that need a hardware
     *                        factor, and worth surfacing because granting one of them to somebody with no
     *                        passkey makes their account unusable until they enrol one
     * @param grantable       whether this API can grant it. False for {@code USER},
     *                        {@code SERVICE_ACCOUNT} and {@code SUPER_ADMIN} — see
     *                        {@code StaffRoleService.requireGrantable} for why each is excluded
     * @param permissions     sorted, so two roles can be diffed by eye
     */
    record RoleDescription(
            Role role,
            int rank,
            String kind,
            boolean staff,
            boolean requiresMfa,
            boolean requiresWebauthn,
            boolean grantable,
            List<String> permissions
    ) {
    }
}
