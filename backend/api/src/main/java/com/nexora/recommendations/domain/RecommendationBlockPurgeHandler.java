package com.nexora.recommendations.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.nexora.platform.event.DomainEventHandler;
import com.nexora.platform.event.OutboxEvent;
import com.nexora.recommendations.infrastructure.CandidateRepository;
import com.nexora.socialgraph.api.GraphEvents;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.util.Set;
import java.util.UUID;

/**
 * Evicts each party of a new block from the other's cached suggestion sets.
 *
 * <h2>A tidiness consumer, not the control</h2>
 * A blocked person never reaches a suggestion list: candidate generation drops blocked ids, and the read path
 * re-checks every candidate through {@code privacy.canViewProfileBatch}, which refuses a blocked pair. What this
 * removes is the stale row a set generated <em>before</em> the block still holds — filtered on read, so it cost a
 * slot on the page rather than disclosing anything, until the set expired (up to 24 hours for people and creators).
 *
 * <h2>Why {@code UserUnblocked} is not handled</h2>
 * An unblock restores nothing ({@code GraphEvents.UserUnblocked}). Regenerating the blocker's sets on unblock would
 * put the person they had just stopped blocking back in front of them within minutes, which reads as the product
 * pushing a reconciliation nobody asked for. The candidate simply becomes eligible again when the cached set next
 * expires and is regenerated.
 *
 * <p>Idempotent: a repeat deletes nothing.
 */
@Component
public class RecommendationBlockPurgeHandler implements DomainEventHandler {

    private static final Logger log = LoggerFactory.getLogger(RecommendationBlockPurgeHandler.class);

    private final CandidateRepository candidates;

    public RecommendationBlockPurgeHandler(CandidateRepository candidates) {
        this.candidates = candidates;
    }

    @Override
    public Set<String> handles() {
        return Set.of(GraphEvents.UserBlocked.TYPE);
    }

    @Override
    @Transactional
    public void handle(OutboxEvent event, JsonNode payload) {
        UUID blockerId = uuid(payload, "blockerId");
        UUID blockedId = uuid(payload, "blockedId");
        if (blockerId == null || blockedId == null) {
            log.warn("Skipping recommendation purge for event {}: incomplete pair in the payload", event.getId());
            return;
        }
        int removed = candidates.deletePair(blockerId, blockedId);
        if (removed > 0) {
            log.debug("Evicted {} cached candidate row(s) for the block between {} and {}", removed, blockerId,
                    blockedId);
        }
    }

    private static UUID uuid(JsonNode node, String field) {
        JsonNode value = node == null ? null : node.get(field);
        if (value == null || value.isNull()) {
            return null;
        }
        try {
            return UUID.fromString(value.asText());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
