package com.nexora.identity.domain;

import com.nexora.identity.api.RolePermissionCatalogue;
import com.nexora.identity.api.RolePermissions;
import com.nexora.platform.security.Role;
import org.springframework.stereotype.Service;

import java.util.Comparator;
import java.util.List;
import java.util.Set;

/**
 * Reads the compiled role table.
 *
 * <p>Holds no state and touches no database: {@code RolePermissions} is a static map, and that is the
 * point of it. This class exists only so the table crosses the module boundary as a record rather than as
 * a raw {@code Set<String>} keyed by an enum, and so {@code admin} does not import
 * {@code identity.api.RolePermissions} directly and start depending on its internal shape.
 */
@Service
public class RolePermissionCatalogueService implements RolePermissionCatalogue {

    /**
     * Roles this platform refuses to grant over HTTP.
     *
     * <p>Duplicated from {@code StaffRoleService.requireGrantable} rather than shared, and that duplication
     * is deliberate — with a caveat. The rule there is an authorization decision and must not be able to be
     * relaxed by editing a display concern; the value here is a hint so a console can grey a row out. If
     * they disagree the API still refuses, which is the safe direction. Were this the other way round — the
     * service asking the catalogue — a change here would widen what can be granted.
     */
    private static final Set<Role> NOT_GRANTABLE =
            Set.of(Role.USER, Role.SERVICE_ACCOUNT, Role.SUPER_ADMIN);

    @Override
    public List<RoleDescription> describeAll() {
        return java.util.Arrays.stream(Role.values())
                .sorted(Comparator.comparingInt(Role::rank).thenComparing(Role::name))
                .map(RolePermissionCatalogueService::describe)
                .toList();
    }

    private static RoleDescription describe(Role role) {
        return new RoleDescription(
                role,
                role.rank(),
                role.kind().name(),
                role.isStaff(),
                role.requiresMfa(),
                role.requiresWebauthn(),
                !NOT_GRANTABLE.contains(role),
                // Sorted so two roles can be compared by eye. RolePermissions returns a Set, whose iteration
                // order is unspecified — an unsorted list would reorder between JVM runs and make an
                // otherwise-identical response look like a change.
                RolePermissions.forRole(role).stream().sorted().toList());
    }
}
