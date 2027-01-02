package com.nexora.stories.domain;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.ratelimit.RateLimitPolicy;
import com.nexora.platform.ratelimit.RateLimiter;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.stories.api.StoryPollResults;
import com.nexora.stories.infrastructure.StoryPollVoteRepository;
import com.nexora.stories.infrastructure.StoryRepository;
import com.nexora.stories.infrastructure.StoryStickerRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Voting in a story's poll sticker.
 *
 * <h2>The rules, in the order they are checked</h2>
 * <ol>
 *   <li>The story must be visible to the voter <em>now</em>, through the same {@link StoryVisibility} gate a read
 *       uses — so a block, an audience the voter is outside, a safety label or expiry all refuse the vote exactly
 *       as they would refuse the frame. An expired story's poll is closed: a story poll dies with its story.</li>
 *   <li>The sticker must be a {@code POLL} on that story. Anything else is {@code POLL_NOT_FOUND}.</li>
 *   <li>The author does not vote in their own poll.</li>
 *   <li>One vote per person, not changeable. A repeat of the same option is idempotent and returns the
 *       results; a different option is {@code POLL_ALREADY_VOTED}.</li>
 * </ol>
 */
@Service
public class StoryPollService {

    private static final Logger log = LoggerFactory.getLogger(StoryPollService.class);

    private static final TypeReference<Map<String, Object>> PAYLOAD_TYPE = new TypeReference<>() {
    };

    private final StoryRepository stories;
    private final StoryStickerRepository stickers;
    private final StoryPollVoteRepository votes;
    private final StoryVisibility visibility;
    private final RateLimiter rateLimiter;
    private final ObjectMapper json;
    private final Clock clock;

    public StoryPollService(StoryRepository stories,
                            StoryStickerRepository stickers,
                            StoryPollVoteRepository votes,
                            StoryVisibility visibility,
                            RateLimiter rateLimiter,
                            ObjectMapper json,
                            Clock clock) {
        this.stories = stories;
        this.stickers = stickers;
        this.votes = votes;
        this.visibility = visibility;
        this.rateLimiter = rateLimiter;
        this.json = json;
        this.clock = clock;
    }

    /**
     * Casts the caller's vote and returns the poll as they now see it — with the tally, because a voter may see
     * results.
     *
     * @throws NexoraException {@code STORY_NOT_FOUND} / {@code STORY_EXPIRED} from the story gate,
     *         {@code POLL_NOT_FOUND} for a sticker that is not a poll on this story, {@code VALIDATION_FAILED}
     *         for the author or an option out of range, {@code POLL_ALREADY_VOTED} for a different second vote
     */
    @Transactional
    public StoryPollResults vote(NexoraPrincipal voter, UUID storyId, UUID stickerId, Integer optionIndex) {
        votes.lockVoter(stickerId, voter.userId());
        StoryEntity story = stories.findAnyById(storyId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.STORY_NOT_FOUND));
        visibility.enforce(voter, story);

        StoryStickerEntity sticker = stickers.findById(stickerId)
                .filter(candidate -> candidate.getStoryId().equals(storyId))
                .filter(candidate -> candidate.getKind() == StoryStickerEntity.StickerKind.POLL)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.POLL_NOT_FOUND));

        UUID voterId = voter.userId();
        Instant now = clock.instant();
        if (voterId.equals(story.getAuthorId())) {
            throw NexoraException.validation("optionIndex", "OWN_POLL", "You can't vote in your own poll.");
        }
        if (!story.isLiveFor(now)) {
            // The author passes the gate after expiry; nobody else does, so this is belt and braces.
            throw new NexoraException(ErrorCode.POLL_CLOSED);
        }

        Map<String, Object> payload = payloadOf(sticker);
        List<String> options = StoryStickerRules.pollOptions(payload);
        checkOption(optionIndex, options.size());

        var existing = votes.find(stickerId, voterId);
        if (existing.isPresent()) {
            if (existing.get().getOptionIndex() != optionIndex) {
                throw new NexoraException(ErrorCode.POLL_ALREADY_VOTED);
            }
            return results(voterId, story, sticker, payload, now);
        }

        rateLimiter.consumeOrThrow(RateLimitPolicy.REACTION_WRITE, RateLimiter.userKey(voterId));
        try {
            votes.saveAndFlush(StoryPollVoteEntity.of(stickerId, storyId, voterId, optionIndex, now));
        } catch (DataIntegrityViolationException e) {
            // A concurrent second tap from the same account. The primary key is what makes one vote per person
            // true; the loser of the race is told the same thing a later second vote would be.
            throw new NexoraException(ErrorCode.POLL_ALREADY_VOTED);
        }
        log.debug("Story poll {} on {} voted by {}", stickerId, storyId, voterId);
        return results(voterId, story, sticker, payload, now);
    }

    /**
     * Whether an option index is valid for a poll of this size.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code optionIndex})
     */
    static void checkOption(Integer optionIndex, int optionCount) {
        if (optionIndex == null) {
            throw NexoraException.validation("optionIndex", "REQUIRED", "Choose an answer.");
        }
        if (optionIndex < 0 || optionIndex >= optionCount) {
            throw NexoraException.validation("optionIndex", "OUT_OF_RANGE", "That answer isn't in this poll.");
        }
    }

    private StoryPollResults results(UUID viewerId, StoryEntity story, StoryStickerEntity sticker,
                                     Map<String, Object> payload, Instant now) {
        Map<Integer, Long> tally = new LinkedHashMap<>();
        Integer own = null;
        for (Object[] row : votes.tally(List.of(sticker.getId()), viewerId)) {
            int optionIndex = ((Number) row[1]).intValue();
            tally.put(optionIndex, ((Number) row[2]).longValue());
            if (((Number) row[3]).longValue() > 0) {
                own = optionIndex;
            }
        }
        return StoryProjector.pollResults(viewerId, story, payload, tally, own, now);
    }

    private Map<String, Object> payloadOf(StoryStickerEntity sticker) {
        try {
            return json.readValue(sticker.getPayload(), PAYLOAD_TYPE);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw NexoraException.notFound(ErrorCode.POLL_NOT_FOUND);
        }
    }
}
