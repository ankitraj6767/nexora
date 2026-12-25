package com.nexora.communities.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.pagination.Cursor;
import com.nexora.platform.pagination.CursorKeys;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.PrivacyDecision;
import com.nexora.privacy.api.PrivacyDecisionService;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiFunction;
import java.util.function.Function;

/** Ordinary membership/approval queue projection after the caller's container authority is established. */
final class CommunityReaderPage {

    private static final int MIN_BATCH = 50;
    private static final int MAX_BATCHES = 20;
    private static final Set<NexoraPrincipal.AccountState> MANAGEABLE_INACTIVE = Set.of(
            NexoraPrincipal.AccountState.SUSPENDED, NexoraPrincipal.AccountState.DEACTIVATED,
            NexoraPrincipal.AccountState.BANNED);

    private CommunityReaderPage() {
    }

    /**
     * Membership and an application intentionally reveal a minimal identity in that context. A discretionary
     * profile-visibility setting therefore does not itself withhold a roster/queue row. Every other denial is
     * fail-closed, except an explicitly resolved inactive account shown to a moderator for legitimate cleanup.
     */
    static <T> List<T> contextualRows(NexoraPrincipal reader, List<T> rows, boolean moderator,
                                       Function<T, UUID> userId, PrivacyDecisionService privacy) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, PrivacyDecision> decisions = privacy.canViewProfileBatch(reader,
                rows.stream().map(userId).toList());
        if (decisions == null) {
            return List.of();
        }
        return rows.stream().filter(row -> {
            PrivacyDecision decision = decisions.get(userId.apply(row));
            return decision != null && (decision.isAllowed()
                    || (decision.rule() == PrivacyDecision.Rule.SETTING
                        && decision.reason() != null && decision.reason().startsWith("PROFILE_VISIBILITY_"))
                    || (moderator && knownManageableState(decision)));
        }).toList();
    }

    /** A context projection still requires a real account, not an unresolved or erased identity. */
    static boolean renderAccount(AccountDirectory.Account account, boolean moderator) {
        return account != null && account.state() != null && (account.state().isDiscoverable()
                || (moderator && MANAGEABLE_INACTIVE.contains(account.state())));
    }

    /** Only a known inactive account state gives moderators the existing cleanup exception. */
    static boolean managerActionAllowed(PrivacyDecision decision) {
        return decision != null && (decision.isAllowed() || knownManageableState(decision));
    }

    private static boolean knownManageableState(PrivacyDecision decision) {
        return decision.rule() == PrivacyDecision.Rule.ACCOUNT_STATE
                && MANAGEABLE_INACTIVE.stream().anyMatch(state -> ("STATE_" + state.name()).equals(decision.reason()));
    }

    record Boundary(Instant at, UUID id) {
    }

    record Result<T>(List<T> items, Boundary next) {
    }

    /** The numeric legacy timestamp still decodes; newly issued cursors retain database precision. */
    static Boundary boundary(Optional<Cursor> decoded) {
        return decoded.map(cursor -> {
            Instant at;
            try {
                at = Instant.ofEpochMilli(Long.parseLong(cursor.sortKey()));
            } catch (NumberFormatException ignored) {
                at = CursorKeys.instant(cursor.sortKey());
            }
            return new Boundary(at, cursor.lastId());
        }).orElse(null);
    }

    /**
     * The candidate boundary is private to this scan. Signed (not encrypted) continuation keys must only contain
     * a row actually rendered. Bound work on lists dominated by withheld people; if no row is rendered at the
     * bound, stop without issuing a hidden boundary. Nonempty short pages can still continue from the last row.
     */
    static <S, T> Result<T> scan(int size, Boundary after, BiFunction<Boundary, Integer, List<S>> fetch,
                                 Function<List<S>, List<T>> project, Function<S, Boundary> candidateKey,
                                 Function<T, Boundary> visibleKey) {
        int fetchSize = Math.max(MIN_BATCH, size + 1);
        List<T> visible = new ArrayList<>(size + 1);
        boolean exhausted = false;
        for (int batch = 0; batch < MAX_BATCHES; batch++) {
            List<S> rows = fetch.apply(after, fetchSize);
            if (rows.isEmpty()) {
                exhausted = true;
                break;
            }
            for (T item : project.apply(rows)) {
                visible.add(item);
                if (visible.size() > size) {
                    List<T> page = List.copyOf(visible.subList(0, size));
                    return new Result<>(page, visibleKey.apply(page.getLast()));
                }
            }
            if (rows.size() < fetchSize) {
                exhausted = true;
                break;
            }
            after = candidateKey.apply(rows.getLast());
        }
        return new Result<>(List.copyOf(visible),
                exhausted || visible.isEmpty() ? null : visibleKey.apply(visible.getLast()));
    }
}
