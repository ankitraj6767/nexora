package com.nexora.profiles.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.api.InterestProfile;
import com.nexora.profiles.infrastructure.InterestStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Interests: the curated topic vocabulary, and which topics an account chose.
 *
 * <h2>What choosing an interest does</h2>
 * It reaches the ranked home feed and discover through the hashtags each topic covers ({@link InterestHashtags}),
 * at half the weight of following the tag itself, and it shapes topic suggestions. It is never shown to anybody
 * else: there is no public interest list and no count of who chose what, and it is not an advertising segment.
 */
@Service
public class InterestService implements InterestProfile {

    private static final Logger log = LoggerFactory.getLogger(InterestService.class);

    /**
     * Most interests one account may choose. Thirty of a thirty-four-topic vocabulary is "everything", which is
     * the same signal as none; the cap exists so the choice stays a choice.
     */
    public static final int MAX_INTERESTS = 30;

    private final InterestStore store;
    private final AccountDirectory accounts;
    private final Clock clock;

    public InterestService(InterestStore store, AccountDirectory accounts, Clock clock) {
        this.store = store;
        this.accounts = accounts;
        this.clock = clock;
    }

    /** The active vocabulary, in display order. */
    @Override
    @Transactional(readOnly = true)
    public List<Topic> vocabulary() {
        return store.activeTopics().stream()
                .map(topic -> new Topic(topic.id(), topic.key(), topic.category(), topic.sortOrder(),
                        InterestHashtags.forTopic(topic.key())))
                .toList();
    }

    /** The caller's own chosen interests. */
    @Transactional(readOnly = true)
    public List<InterestChoice> mine(NexoraPrincipal actor) {
        return store.chosenBy(actor.userId());
    }

    /**
     * Replaces the caller's interests with exactly {@code keys}.
     *
     * <p>A replacement rather than add/remove, because the client holds the whole picker and sends what is
     * ticked; concurrent owner replacements serialize, so the last committed replacement wins rather than
     * interleaving. Duplicates
     * are collapsed; an empty list clears. Keys are matched case-insensitively against the <em>active</em>
     * vocabulary, and any unknown key refuses the whole request, naming it, rather than silently saving the rest —
     * a client with a stale vocabulary should find out.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for an unknown key or more than {@link #MAX_INTERESTS}
     */
    @Transactional
    public List<InterestChoice> replace(NexoraPrincipal actor, List<String> keys) {
        Set<String> requested = new LinkedHashSet<>();
        if (keys != null) {
            for (String key : keys) {
                if (key != null && !key.isBlank()) {
                    requested.add(key.strip().toLowerCase(Locale.ROOT));
                }
            }
        }
        if (requested.size() > MAX_INTERESTS) {
            throw NexoraException.validation("keys", "TOO_MANY",
                    "Choose up to %d interests.".formatted(MAX_INTERESTS));
        }

        // The owner row exists even when its explicit choices are empty. Lock it before the authoritative
        // vocabulary and replacement/readback so concurrent full writes cannot merge instead of replacing.
        var state = accounts.lockStateForSecurityChange(actor.userId())
                .orElseThrow(() -> new NexoraException(ErrorCode.SESSION_REVOKED));
        if (!state.canAuthenticate()) {
            throw new NexoraException(ErrorCode.SESSION_REVOKED);
        }
        if (!state.canWrite()) {
            throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
        }

        Map<String, UUID> vocabulary = new LinkedHashMap<>();
        store.activeTopics().forEach(topic -> vocabulary.put(topic.key(), topic.id()));

        List<UUID> topicIds = new ArrayList<>(requested.size());
        for (String key : requested) {
            UUID id = vocabulary.get(key);
            if (id == null) {
                throw NexoraException.validation("keys", "UNKNOWN_INTEREST",
                        "\"%s\" isn't one of the interests you can choose.".formatted(key));
            }
            topicIds.add(id);
        }

        store.replaceExplicit(actor.userId(), topicIds, clock.instant());
        log.debug("{} now has {} interest(s)", actor.userId(), topicIds.size());
        return store.chosenBy(actor.userId());
    }

    // ------------------------------------------------------------------ InterestProfile

    @Override
    @Transactional(readOnly = true)
    public Set<String> impliedHashtags(UUID userId) {
        if (userId == null) {
            return Set.of();
        }
        Set<String> tags = new LinkedHashSet<>();
        for (InterestChoice chosen : store.chosenBy(userId)) {
            tags.addAll(InterestHashtags.forTopic(chosen.key()));
        }
        return Set.copyOf(tags);
    }

    @Override
    @Transactional(readOnly = true)
    public Set<String> chosenTopicKeys(UUID userId) {
        if (userId == null) {
            return Set.of();
        }
        Set<String> keys = new LinkedHashSet<>();
        store.chosenBy(userId).forEach(chosen -> keys.add(chosen.key()));
        return Set.copyOf(keys);
    }
}
