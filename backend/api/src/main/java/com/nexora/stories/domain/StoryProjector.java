package com.nexora.stories.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.nexora.identity.api.AccountDirectory;
import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.profiles.api.ProfileSummaries;
import com.nexora.reactions.api.ReactionTarget;
import com.nexora.reactions.api.ViewerReactions;
import com.nexora.stories.api.StoryPollResults;
import com.nexora.stories.api.StoryStickerView;
import com.nexora.stories.api.StoryTrayEntry;
import com.nexora.stories.api.StoryView;
import com.nexora.stories.api.StoryViewerView;
import com.nexora.stories.infrastructure.StoryPollVoteRepository;
import com.nexora.stories.infrastructure.StoryStickerRepository;
import com.nexora.stories.infrastructure.StoryViewRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Builds the story projections.
 *
 * <p>Separate from the service for the same reason {@code CommunityProjector} is: batching. A story set of
 * six frames needs, per frame, its media rendition, its stickers and whether the viewer has watched it.
 * Asked per frame that is eighteen queries; asked here it is three, whatever the set size.
 *
 * <h2>{@code viewCount} is populated only for the author</h2>
 * Not filtered out later by a controller — decided here, once, from the viewer id. A projector that returned
 * the count and left the decision to its callers would eventually be reused on a surface that forgot.
 */
@Component
public class StoryProjector {

    private static final Logger log = LoggerFactory.getLogger(StoryProjector.class);

    /** Sticker payload shape, held once so the conversion is typed rather than raw. */
    private static final com.fasterxml.jackson.core.type.TypeReference<Map<String, Object>> PAYLOAD_TYPE =
            new com.fasterxml.jackson.core.type.TypeReference<>() {
            };

    private final StoryStickerRepository stickers;
    private final StoryViewRepository views;
    private final MediaAccess media;
    private final AccountDirectory accounts;
    private final ProfileSummaries profiles;
    private final ViewerReactions reactions;
    private final StoryPollVoteRepository pollVotes;
    private final ObjectMapper json;
    private final Clock clock;

    public StoryProjector(StoryStickerRepository stickers,
                          StoryViewRepository views,
                          MediaAccess media,
                          AccountDirectory accounts,
                          ProfileSummaries profiles,
                          ViewerReactions reactions,
                          StoryPollVoteRepository pollVotes,
                          ObjectMapper json,
                          Clock clock) {
        this.stickers = stickers;
        this.views = views;
        this.media = media;
        this.accounts = accounts;
        this.profiles = profiles;
        this.reactions = reactions;
        this.pollVotes = pollVotes;
        this.json = json;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ stories

    /** One story. Written in terms of {@link #projectAll} so the two cannot answer differently. */
    @Transactional(readOnly = true)
    public StoryView project(NexoraPrincipal viewer, StoryEntity story) {
        List<StoryView> projected = projectAll(viewer, List.of(story));
        return projected.isEmpty() ? null : projected.getFirst();
    }

    /** Avatar asset ids for a set of accounts, as the tray needs them. */
    @Transactional(readOnly = true)
    public Map<UUID, UUID> avatars(NexoraPrincipal viewer, Collection<UUID> userIds) {
        return avatarsFor(viewer, userIds);
    }

    /**
     * A set of stories for one viewer, in a fixed number of queries.
     *
     * <p>Every input appears in the output. Filtering happens in {@link StoryVisibility#visible} before this
     * is reached, so a story arriving here has already been permitted — and dropping one silently at this
     * layer would make a set shorter than the count the tray promised.
     */
    @Transactional(readOnly = true)
    public List<StoryView> projectAll(NexoraPrincipal viewer, List<StoryEntity> stories) {
        if (stories.isEmpty()) {
            return List.of();
        }
        UUID viewerId = viewer == null || viewer.isAnonymous() ? null : viewer.userId();
        List<UUID> storyIds = stories.stream().map(StoryEntity::getId).toList();

        Map<UUID, List<StoryStickerView>> stickersByStory = stickersFor(viewerId, stories);
        Set<UUID> watched = viewerId == null
                ? Set.of()
                : new HashSet<>(views.findWatchedAmong(viewerId, storyIds));

        // One query for the whole set, for the same reason the two above are batched. Skipped entirely for an
        // anonymous reader, who has no reactions by definition — and `ownReactionsAmong` would return an empty
        // map for a null actor anyway, so this is a saved round trip rather than a correctness guard.
        Map<UUID, String> ownReactions = viewerId == null
                ? Map.of()
                : reactions.ownReactionsAmong(viewerId, ReactionTarget.STORY, new LinkedHashSet<>(storyIds));

        Set<UUID> assetIds = new LinkedHashSet<>();
        stories.forEach(story -> {
            if (story.getMediaAssetId() != null) {
                assetIds.add(story.getMediaAssetId());
            }
        });
        Map<UUID, MediaView> rendered = assetIds.isEmpty() ? Map.of() : media.renderAll(assetIds);

        Map<UUID, AccountDirectory.Account> authors = accountsFor(
                stories.stream().map(StoryEntity::getAuthorId).toList());
        Map<UUID, UUID> avatars = avatarsFor(viewer, authors.keySet());

        List<StoryView> out = new ArrayList<>(stories.size());
        for (StoryEntity story : stories) {
            AccountDirectory.Account author = authors.get(story.getAuthorId());
            boolean isAuthor = viewerId != null && viewerId.equals(story.getAuthorId());
            out.add(new StoryView(
                    story.getId(),
                    story.getAuthorId(),
                    author == null ? null : author.handle(),
                    author == null ? null : author.displayName(),
                    avatars.get(story.getAuthorId()),
                    story.getKind(),
                    story.getMediaAssetId() == null ? null : rendered.get(story.getMediaAssetId()),
                    story.getTextBody(),
                    story.getBackground(),
                    story.getAudience(),
                    stickersByStory.getOrDefault(story.getId(), List.of()),
                    // The author has, by definition, seen their own story. Reporting false would put an
                    // unwatched ring on the viewer's own tray row forever.
                    isAuthor || watched.contains(story.getId()),
                    isAuthor ? story.getViewCount() : null,
                    // Not author-gated, unlike viewCount directly above. Reacting is a deliberate public act;
                    // watching is not.
                    story.getReactionCount(),
                    ownReactions.get(story.getId()),
                    story.getCreatedAt(),
                    story.getExpiresAt(),
                    story.getArchivedAt()));
        }
        return List.copyOf(out);
    }

    // ------------------------------------------------------------------ tray

    /**
     * Groups live stories into tray rows.
     *
     * <p>Ordering is: the viewer's own row first, then rows with unwatched stories, then the rest — each
     * group by most recent story. Own-first because it is a control ("add to your story") rather than
     * content; unwatched-first because the tray's job is to surface what is new, and a chronological tray
     * puts a story the viewer already watched twenty minutes ago above one they have not seen.
     *
     * @param authorsWithAvatars pre-resolved so this does not issue a query per row
     */
    public List<StoryTrayEntry> projectTray(UUID viewerId,
                                            List<StoryEntity> liveStories,
                                            Set<UUID> watchedStoryIds,
                                            Map<UUID, AccountDirectory.Account> authorsWithAvatars,
                                            Map<UUID, UUID> avatars) {
        Map<UUID, List<StoryEntity>> byAuthor = new LinkedHashMap<>();
        for (StoryEntity story : liveStories) {
            byAuthor.computeIfAbsent(story.getAuthorId(), key -> new ArrayList<>()).add(story);
        }

        List<StoryTrayEntry> rows = new ArrayList<>(byAuthor.size());
        byAuthor.forEach((authorId, authorStories) -> {
            AccountDirectory.Account author = authorsWithAvatars.get(authorId);
            if (author == null) {
                // An author whose account no longer resolves is dropped rather than rendered nameless. A
                // faceless tray row is one nobody can act on, and it is the one place a deleted account's id
                // would still be handed to a client.
                return;
            }
            boolean isSelf = authorId.equals(viewerId);
            int unwatched = 0;
            java.time.Instant newest = null;
            for (StoryEntity story : authorStories) {
                if (!isSelf && !watchedStoryIds.contains(story.getId())) {
                    unwatched++;
                }
                if (newest == null || story.getCreatedAt().isAfter(newest)) {
                    newest = story.getCreatedAt();
                }
            }
            rows.add(new StoryTrayEntry(authorId, author.handle(), author.displayName(),
                    avatars.get(authorId), authorStories.size(), unwatched, newest, isSelf));
        });

        rows.sort((a, b) -> {
            if (a.isSelf() != b.isSelf()) {
                return a.isSelf() ? -1 : 1;
            }
            boolean aUnwatched = a.unwatchedCount() > 0;
            boolean bUnwatched = b.unwatchedCount() > 0;
            if (aUnwatched != bUnwatched) {
                return aUnwatched ? -1 : 1;
            }
            return b.newestAt().compareTo(a.newestAt());
        });
        return List.copyOf(rows);
    }

    // ------------------------------------------------------------------ viewers

    /**
     * The author's viewer list.
     *
     * <p>Viewers whose account no longer resolves are omitted, so the list can be shorter than
     * {@code viewCount}. That is the honest result: the count is a count of watches and the list is a list of
     * people, and an erased account watched the story without still being a person to name.
     */
    @Transactional(readOnly = true)
    public List<StoryViewerView> projectViewers(NexoraPrincipal author, List<StoryViewEntity> rows) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, AccountDirectory.Account> byId = accountsFor(
                rows.stream().map(StoryViewEntity::getViewerId).toList());
        Map<UUID, UUID> avatars = avatarsFor(author, byId.keySet());

        List<StoryViewerView> out = new ArrayList<>(rows.size());
        for (StoryViewEntity row : rows) {
            AccountDirectory.Account account = byId.get(row.getViewerId());
            if (account == null) {
                continue;
            }
            out.add(new StoryViewerView(row.getViewerId(), account.handle(), account.displayName(),
                    avatars.get(row.getViewerId()), row.isCompleted(), row.getViewedAt()));
        }
        return List.copyOf(out);
    }

    // ------------------------------------------------------------------ helpers

    /**
     * Stickers for a set of stories, with poll tallies, in at most two queries whatever the set size:
     * the stickers and a single tally snapshot including the viewer's own votes.
     */
    private Map<UUID, List<StoryStickerView>> stickersFor(UUID viewerId, List<StoryEntity> stories) {
        Map<UUID, StoryEntity> storiesById = new LinkedHashMap<>();
        stories.forEach(story -> storiesById.put(story.getId(), story));
        List<StoryStickerEntity> rows = stickers.findByStories(storiesById.keySet());

        List<UUID> pollIds = rows.stream()
                .filter(sticker -> sticker.getKind() == StoryStickerEntity.StickerKind.POLL)
                .map(StoryStickerEntity::getId)
                .toList();
        Map<UUID, Map<Integer, Long>> tallies = new LinkedHashMap<>();
        Map<UUID, Integer> ownVotes = new LinkedHashMap<>();
        if (!pollIds.isEmpty()) {
            for (Object[] row : pollVotes.tally(pollIds, viewerId)) {
                UUID stickerId = (UUID) row[0];
                int optionIndex = ((Number) row[1]).intValue();
                tallies.computeIfAbsent(stickerId, key -> new LinkedHashMap<>())
                        .put(optionIndex, ((Number) row[2]).longValue());
                if (((Number) row[3]).longValue() > 0) {
                    ownVotes.put(stickerId, optionIndex);
                }
            }
        }

        Instant now = clock.instant();
        Map<UUID, List<StoryStickerView>> byStory = new LinkedHashMap<>();
        for (StoryStickerEntity sticker : rows) {
            Map<String, Object> payload = payloadOf(sticker);
            StoryPollResults poll = null;
            if (sticker.getKind() == StoryStickerEntity.StickerKind.POLL) {
                StoryEntity story = storiesById.get(sticker.getStoryId());
                poll = pollResults(viewerId, story, payload, tallies.getOrDefault(sticker.getId(), Map.of()),
                        ownVotes.get(sticker.getId()), now);
            }
            byStory.computeIfAbsent(sticker.getStoryId(), key -> new ArrayList<>())
                    .add(new StoryStickerView(sticker.getId(), sticker.getKind().name(),
                            payload, sticker.getPositionX(), sticker.getPositionY(), poll));
        }
        return byStory;
    }

    /**
     * One poll as this viewer may see it. The disclosure rule lives here and only here — see
     * {@link StoryPollResults}.
     */
    static StoryPollResults pollResults(UUID viewerId, StoryEntity story, Map<String, Object> payload,
                                        Map<Integer, Long> tally, Integer ownVote, Instant now) {
        List<String> options = StoryStickerRules.pollOptions(payload);
        boolean isAuthor = viewerId != null && story != null && viewerId.equals(story.getAuthorId());
        boolean disclosed = isAuthor || ownVote != null;
        List<Long> counts = null;
        Long total = null;
        if (disclosed) {
            List<Long> perOption = new ArrayList<>(options.size());
            long sum = 0;
            for (int i = 0; i < options.size(); i++) {
                long count = tally.getOrDefault(i, 0L);
                perOption.add(count);
                sum += count;
            }
            counts = perOption;
            total = sum;
        }
        boolean live = story != null && story.isLiveFor(now);
        boolean canVote = viewerId != null && !isAuthor && ownVote == null && live && !options.isEmpty();
        return new StoryPollResults(options, counts, total, isAuthor ? null : ownVote, canVote);
    }

    /**
     * Parses a sticker payload, degrading to an empty map.
     *
     * <p>A malformed payload is a bug in whatever wrote it and must not fail the read: a story is watched
     * once and briefly, and losing the frame because one overlay will not parse is a worse outcome than
     * losing the overlay.
     */
    private Map<String, Object> payloadOf(StoryStickerEntity sticker) {
        try {
            JsonNode node = json.readTree(sticker.getPayload());
            // A TypeReference rather than Map.class: the raw form compiles with an unchecked-conversion
            // warning, and this repository treats warnings as signal.
            return json.convertValue(node, PAYLOAD_TYPE);
        } catch (RuntimeException | com.fasterxml.jackson.core.JsonProcessingException e) {
            log.warn("Sticker {} on story {} has an unreadable payload; rendering it empty",
                    sticker.getId(), sticker.getStoryId());
            return Map.of();
        }
    }

    private Map<UUID, AccountDirectory.Account> accountsFor(Collection<UUID> userIds) {
        Set<UUID> unique = new LinkedHashSet<>(userIds);
        unique.remove(null);
        if (unique.isEmpty()) {
            return Map.of();
        }
        Map<UUID, AccountDirectory.Account> byId = new LinkedHashMap<>();
        accounts.findAllById(unique).forEach(a -> byId.put(a.userId(), a));
        return byId;
    }

    /**
     * Avatar asset ids for a set of accounts.
     *
     * <p>Asked of {@code profiles} rather than carried on {@code AccountDirectory.Account}, because the
     * directory record is deliberately narrow — adding an avatar to it would mean every module that resolves
     * a handle also loads a profile row.
     */
    private Map<UUID, UUID> avatarsFor(NexoraPrincipal viewer, Collection<UUID> userIds) {
        if (userIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, UUID> avatars = new LinkedHashMap<>();
        profiles.summariesOf(viewer, userIds).forEach((userId, summary) -> {
            if (summary.avatarMediaId() != null) {
                avatars.put(userId, summary.avatarMediaId());
            }
        });
        return avatars;
    }
}
