package com.nexora.pages.api;

import java.time.Instant;
import java.util.UUID;

/**
 * One role holder on a page, shown only to other role holders.
 *
 * <p>Handle, name and role. Nothing else, by construction: the roster answers "who can act on this page", and a
 * row carrying follower counts or bios would turn an administrative list into a profile surface.
 *
 * @param grantedBy who gave them the role, or null for the owner. Real accountability — a page whose roster
 *                  cannot say who added whom is one where an unexpected admin has no explanation
 */
public record PageMemberView(
        UUID userId,
        String handle,
        String displayName,
        UUID avatarMediaId,
        PageRole role,
        UUID grantedBy,
        Instant since
) {
}
