package com.nexora.platform.security;

import java.util.Collection;
import java.util.List;

/**
 * Domain reputation lookup, implemented by the {@code security} module ({@code security_link_reputation}).
 *
 * <p>In {@code platform} for the same reason as {@code SecuritySignals}: the callers are {@code posts},
 * {@code comments} and {@code messaging}, and each of them is reachable <em>from</em> {@code security} through
 * {@code moderation}, so none may import it. Callers normally go through {@link LinkGuard}, which extracts the
 * hosts, applies the verdict and records the signal, rather than calling this directly.
 */
public interface LinkReputation {

    /**
     * The verdict for a set of canonical hosts (see {@code LinkHosts}).
     *
     * <p>Parent domains are matched too: an entry for {@code evil.test} applies to {@code a.evil.test}. An
     * {@code ALLOWED} entry on a more specific name overrides a {@code BLOCKED} or {@code SUSPICIOUS} entry on a
     * parent, so a blocked hosting domain can still have one known-good tenant allowed. Expired entries are ignored.
     */
    Assessment assess(Collection<String> canonicalHosts);

    /**
     * @param blocked    hosts (as written) that matched a {@code BLOCKED} entry
     * @param suspicious hosts that matched a {@code SUSPICIOUS} entry and nothing blocked
     */
    record Assessment(List<String> blocked, List<String> suspicious) {

        public static final Assessment CLEAN = new Assessment(List.of(), List.of());

        public Assessment {
            blocked = blocked == null ? List.of() : List.copyOf(blocked);
            suspicious = suspicious == null ? List.of() : List.copyOf(suspicious);
        }

        public boolean isBlocked() {
            return !blocked.isEmpty();
        }

        public boolean isSuspicious() {
            return !suspicious.isEmpty();
        }
    }
}
