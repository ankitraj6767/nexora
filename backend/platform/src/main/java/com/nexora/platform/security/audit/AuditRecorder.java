package com.nexora.platform.security.audit;

import com.nexora.platform.security.NexoraPrincipal;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * The purpose-built audit write, for modules that cannot import {@code admin.api.AdminAuditTrail}.
 *
 * <p>{@code AdminAuditTrail} is the right port for {@code admin}'s own actions, but several privileged writes live in
 * modules that sit elsewhere in the dependency graph — runtime configuration in {@code featureflags}, data-request
 * administration in {@code users}, a case-content read in {@code moderation} — and none of them may import
 * {@code admin} without adding an edge the architecture does not want. So the generic form of the write lives here,
 * next to {@link AuditTrailPort}, and the {@code security} module implements both.
 *
 * <h2>Contract</h2>
 * Must be called inside the caller's transaction and must fail that transaction when the row cannot be written
 * ({@code Propagation.MANDATORY} in the implementation). A privileged write whose audit row failed must not commit;
 * that is the difference between this and {@link AuditTrailPort#recordAuditedAccess}, which is the weaker backstop.
 *
 * <p>A call also satisfies the interceptor's expectation for an {@code audited = true} route, so the fallback row is
 * not written as well.
 */
public interface AuditRecorder {

    void record(Entry entry);

    /**
     * @param action         dotted, stable: {@code admin.config.updated}
     * @param targetType     what the row is about: {@code RUNTIME_CONFIG}, {@code DATA_REQUEST}
     * @param targetId       the object's id, or null when the target has none (a config key)
     * @param subjectUserId  the account the action affects, when there is one
     * @param reason         the actor's stated reason or justification
     * @param before         state before, ids and labels only
     * @param after          state after, ids and labels only
     * @param fieldsAccessed for a read of personal data: the field names read, never their values
     */
    record Entry(NexoraPrincipal actor,
                 String action,
                 String targetType,
                 UUID targetId,
                 UUID subjectUserId,
                 String reason,
                 Map<String, Object> before,
                 Map<String, Object> after,
                 List<String> fieldsAccessed) {

        public Entry {
            if (actor == null || action == null || action.isBlank()) {
                throw new IllegalArgumentException("An audit entry needs an actor and an action");
            }
            before = before == null ? Map.of() : before;
            after = after == null ? Map.of() : after;
            fieldsAccessed = fieldsAccessed == null ? List.of() : List.copyOf(fieldsAccessed);
        }

        public static Entry write(NexoraPrincipal actor, String action, String targetType, UUID targetId,
                                  UUID subjectUserId, String reason,
                                  Map<String, Object> before, Map<String, Object> after) {
            return new Entry(actor, action, targetType, targetId, subjectUserId, reason, before, after, null);
        }
    }
}
