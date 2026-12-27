package com.nexora.identity.api;

import com.nexora.platform.security.Role;

import java.util.UUID;

/** Primary-authoritative active role proof for a narrowly scoped irreversible administrative action. */
public interface CurrentRoleAuthority {
    /** Current account state and role grant, no cached principal; call in a primary transaction. */
    boolean hasCurrentRole(UUID userId, Role role);

    /** Locks and verifies the target account is currently ACTIVE, without requiring any particular role. */
    boolean lockCurrentActiveAccount(UUID userId);

    /** Locks the current account state and exact role grant in the caller's primary transaction. */
    boolean lockCurrentRole(UUID userId, Role role);
}
