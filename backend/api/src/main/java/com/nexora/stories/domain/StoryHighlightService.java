package com.nexora.stories.domain;

import com.nexora.media.api.MediaAccess;
import com.nexora.media.api.MediaView;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyDecisionService;
import com.nexora.stories.api.StoryHighlightDetail;
import com.nexora.stories.api.StoryHighlightView;
import com.nexora.stories.infrastructure.StoryHighlightItemRepository;
import com.nexora.stories.infrastructure.StoryHighlightRepository;
import com.nexora.stories.infrastructure.StoryRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.domain.Limit;
import org.springframework.stereotype.Service;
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
 * Story highlights: keeping chosen stories on the profile after their day.
 *
 * <h2>Reads re-gate every item, every time</h2>
 * Nothing about who may see a highlighted story is decided when it is added. The profile row and the opened
 * highlight both go through {@link StoryVisibility#visibleInHighlight}, which applies the highlight's audience,
 * the story's own audience, blocks and safety labels at read time. The only thing skipped is expiry — which is
 * the feature.
 *
 * <p>A viewer who may not see the owner's profile gets {@code USER_NOT_FOUND} for the row, the same answer the
 * profile gives. A highlight the viewer can see none of is omitted from the row and {@code STORY_NOT_FOUND} when
 * opened by id — an empty ring would disclose that the owner is keeping something from them.
 *
 * <h2>Writes are the owner's, and only over their own stories</h2>
 * There is no parameter for whose highlight to change: every write loads the highlight and compares its owner to
 * the caller, answering {@code STORY_NOT_FOUND} otherwise (existence is private). A story may only be added by its
 * author, and a deleted story may not be added at all.
 *
 * <h2>Media outlives the author window while highlighted</h2>
 * {@link StoryExpiryWorker#archiveOld} releases a story's media seven days after expiry, and the orphan reaper
 * then deletes it. A highlighted story must keep its picture, so adding one re-claims its asset (idempotent for
 * one still attached) and the worker skips detaching anything in a highlight. Taking a story out of its last
 * highlight releases the asset again once the story is archived. An asset that is already gone cannot be
 * brought back, and adding that story is refused rather than producing an empty frame.
 */
@Service
public class StoryHighlightService {

    private static final Logger log = LoggerFactory.getLogger(StoryHighlightService.class);

    private final StoryHighlightRepository highlights;
    private final StoryHighlightItemRepository items;
    private final StoryRepository stories;
    private final StoryVisibility visibility;
    private final StoryProjector projector;
    private final PrivacyDecisionService privacy;
    private final MediaAccess media;
    private final Clock clock;

    public StoryHighlightService(StoryHighlightRepository highlights,
                                 StoryHighlightItemRepository items,
                                 StoryRepository stories,
                                 StoryVisibility visibility,
                                 StoryProjector projector,
                                 PrivacyDecisionService privacy,
                                 MediaAccess media,
                                 Clock clock) {
        this.highlights = highlights;
        this.items = items;
        this.stories = stories;
        this.visibility = visibility;
        this.projector = projector;
        this.privacy = privacy;
        this.media = media;
        this.clock = clock;
    }

    // ------------------------------------------------------------------ read

    /**
     * One account's highlights, in profile order, gated for this viewer.
     *
     * <p>Not paginated: bounded by {@link StoryHighlightRules#MAX_HIGHLIGHTS_PER_OWNER} and rendered as one row.
     *
     * @throws NexoraException {@code USER_NOT_FOUND} when the viewer may not see the owner's profile
     */
    @Transactional(readOnly = true)
    public List<StoryHighlightView> list(NexoraPrincipal viewer, UUID ownerId) {
        boolean isOwner = ownerId.equals(viewer.userId());
        if (!isOwner && privacy.canViewProfile(viewer, ownerId).isDenied()) {
            throw NexoraException.notFound(ErrorCode.USER_NOT_FOUND);
        }
        List<StoryHighlightEntity> rows = highlights.findByOwner(ownerId,
                Limit.of(StoryHighlightRules.MAX_HIGHLIGHTS_PER_OWNER));
        return project(viewer, ownerId, rows);
    }

    /**
     * One highlight opened, with the stories this viewer may see.
     *
     * @throws NexoraException {@code STORY_NOT_FOUND} for a highlight that does not exist or that this viewer can
     *         see nothing of — deliberately the same answer for both
     */
    @Transactional(readOnly = true)
    public StoryHighlightDetail detail(NexoraPrincipal viewer, UUID highlightId) {
        StoryHighlightEntity highlight = highlights.findById(highlightId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.STORY_NOT_FOUND));
        UUID ownerId = highlight.getOwnerId();
        boolean isOwner = ownerId.equals(viewer.userId());
        if (!isOwner && (privacy.canViewProfile(viewer, ownerId).isDenied()
                || !visibility.audienceAdmits(viewer, ownerId, highlight.getAudience()))) {
            throw NexoraException.notFound(ErrorCode.STORY_NOT_FOUND);
        }
        List<StoryEntity> visible = visibleItems(viewer, highlight, items.findByHighlight(highlightId));
        if (visible.isEmpty() && !isOwner) {
            throw NexoraException.notFound(ErrorCode.STORY_NOT_FOUND);
        }
        StoryEntity cover = cover(highlight, visible);
        StoryHighlightView header = view(viewer, highlight, visible,
                cover == null ? Map.of() : renderCovers(List.of(cover)));
        return new StoryHighlightDetail(header, projector.projectAll(viewer, visible));
    }

    // ------------------------------------------------------------------ write

    /**
     * Creates a highlight from one or more of the owner's stories, appended to the end of the row.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} for the title, audience, story list, cover or capacity;
     *         {@code STORY_NOT_FOUND} for a story that is not the caller's or is deleted
     */
    @Transactional
    public StoryHighlightView create(NexoraPrincipal actor, CreateCommand command) {
        UUID ownerId = actor.userId();
        String title = StoryHighlightRules.title(command.title());
        Audience audience = StoryHighlightRules.audience(command.audience());
        List<UUID> storyIds = StoryHighlightRules.initialStories(command.storyIds());
        if (command.coverStoryId() != null && !storyIds.contains(command.coverStoryId())) {
            throw NexoraException.validation("coverStoryId", "NOT_IN_HIGHLIGHT",
                    "Choose a cover from the stories in this highlight.");
        }
        highlights.lockMutationOwner(ownerId);
        long existing = highlights.countByOwner(ownerId);
        StoryHighlightRules.checkCapacity(existing);

        List<StoryEntity> own = new ArrayList<>(storyIds.size());
        for (UUID storyId : storyIds) {
            StoryEntity story = requireOwnStory(actor, storyId);
            retainMedia(story);
            own.add(story);
        }

        Instant now = clock.instant();
        StoryHighlightEntity highlight = StoryHighlightEntity.create(Uuid7.generate(), ownerId, title, audience,
                command.coverStoryId(), (int) existing, now);
        highlights.save(highlight);
        for (int i = 0; i < own.size(); i++) {
            items.save(StoryHighlightItemEntity.of(highlight.getId(), own.get(i).getId(), i, now));
        }
        log.info("Highlight {} created by {} with {} stor{}", highlight.getId(), ownerId, own.size(),
                own.size() == 1 ? "y" : "ies");
        return ownerView(actor, highlight);
    }

    /**
     * Renames, re-audiences or re-covers a highlight. Absent fields are unchanged.
     *
     * @throws NexoraException {@code STORY_NOT_FOUND} for a highlight that is not the caller's
     */
    @Transactional
    public StoryHighlightView update(NexoraPrincipal actor, UUID highlightId, UpdateCommand command) {
        highlights.lockMutationOwner(actor.userId());
        StoryHighlightEntity highlight = requireOwn(actor, highlightId);
        Instant now = clock.instant();
        if (command.title() != null) {
            highlight.rename(StoryHighlightRules.title(command.title()), now);
        }
        if (command.audience() != null) {
            highlight.changeAudience(StoryHighlightRules.audience(command.audience()), now);
        }
        if (Boolean.TRUE.equals(command.clearCover())) {
            highlight.chooseCover(null, now);
        } else if (command.coverStoryId() != null) {
            boolean member = items.findByHighlight(highlightId).stream()
                    .anyMatch(item -> item.getStoryId().equals(command.coverStoryId()));
            if (!member) {
                throw NexoraException.validation("coverStoryId", "NOT_IN_HIGHLIGHT",
                        "Choose a cover from the stories in this highlight.");
            }
            highlight.chooseCover(command.coverStoryId(), now);
        }
        highlights.save(highlight);
        return ownerView(actor, highlight);
    }

    /**
     * Sets the profile order. The request must name every one of the caller's highlights once.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code highlightIds})
     */
    @Transactional
    public List<StoryHighlightView> reorder(NexoraPrincipal actor, List<UUID> highlightIds) {
        UUID ownerId = actor.userId();
        highlights.lockMutationOwner(ownerId);
        List<StoryHighlightEntity> current = highlights.findByOwner(ownerId,
                Limit.of(StoryHighlightRules.MAX_HIGHLIGHTS_PER_OWNER));
        Map<UUID, StoryHighlightEntity> byId = new LinkedHashMap<>();
        current.forEach(highlight -> byId.put(highlight.getId(), highlight));

        List<UUID> order = StoryHighlightRules.reorder(byId.keySet(), highlightIds);
        List<StoryHighlightEntity> ordered = new ArrayList<>(order.size());
        for (int i = 0; i < order.size(); i++) {
            StoryHighlightEntity highlight = byId.get(order.get(i));
            // The per-owner unique constraint is deferred, so rewriting every position in one transaction does
            // not collide half-way through.
            highlight.moveTo(i);
            ordered.add(highlight);
        }
        highlights.saveAll(ordered);
        return project(actor, ownerId, ordered);
    }

    /** Deletes a highlight. The stories are untouched; only the collection goes. Idempotent for a missing id. */
    @Transactional
    public void delete(NexoraPrincipal actor, UUID highlightId) {
        highlights.lockMutationOwner(actor.userId());
        StoryHighlightEntity highlight = highlights.findById(highlightId).orElse(null);
        if (highlight == null) {
            return;
        }
        if (!highlight.getOwnerId().equals(actor.userId())) {
            throw NexoraException.notFound(ErrorCode.STORY_NOT_FOUND);
        }
        List<UUID> storyIds = items.findByHighlight(highlightId).stream()
                .map(StoryHighlightItemEntity::getStoryId).toList();
        items.deleteByHighlight(highlightId);
        highlights.delete(highlight);
        highlights.flush();
        compactOwner(actor.userId());
        releaseUnhighlighted(storyIds);
        log.info("Highlight {} deleted by {}", highlightId, actor.userId());
    }

    /**
     * Adds one of the caller's stories to the end of a highlight. Idempotent: a story already in it stays where
     * it is.
     *
     * @throws NexoraException {@code STORY_NOT_FOUND} for a highlight or story that is not the caller's,
     *         {@code VALIDATION_FAILED} when the highlight is full or the story's media is gone
     */
    @Transactional
    public StoryHighlightView addStory(NexoraPrincipal actor, UUID highlightId, UUID storyId) {
        highlights.lockMutationOwner(actor.userId());
        StoryHighlightEntity highlight = requireOwn(actor, highlightId);
        StoryEntity story = requireOwnStory(actor, storyId);
        List<StoryHighlightItemEntity> current = items.findByHighlight(highlightId);
        boolean present = current.stream().anyMatch(item -> item.getStoryId().equals(storyId));
        if (!present) {
            StoryHighlightRules.checkItemCapacity(current.size());
            retainMedia(story);
            int next = current.stream().mapToInt(StoryHighlightItemEntity::getPosition).max().orElse(-1) + 1;
            items.save(StoryHighlightItemEntity.of(highlightId, storyId, next, clock.instant()));
        }
        return ownerView(actor, highlight);
    }

    /** Takes a story out of a highlight. Idempotent. The highlight is kept even when it becomes empty. */
    @Transactional
    public void removeStory(NexoraPrincipal actor, UUID highlightId, UUID storyId) {
        highlights.lockMutationOwner(actor.userId());
        StoryHighlightEntity highlight = requireOwn(actor, highlightId);
        List<StoryHighlightItemEntity> current = items.findByHighlight(highlightId);
        StoryHighlightItemEntity target = current.stream()
                .filter(item -> item.getStoryId().equals(storyId))
                .findFirst()
                .orElse(null);
        if (target == null) {
            return;
        }
        items.delete(target);
        List<StoryHighlightItemEntity> rest = new ArrayList<>(current);
        rest.remove(target);
        for (int i = 0; i < rest.size(); i++) {
            rest.get(i).moveTo(i);
        }
        items.saveAll(rest);
        if (storyId.equals(highlight.getCoverStoryId())) {
            highlight.chooseCover(null, clock.instant());
            highlights.save(highlight);
        }
        items.flush();
        releaseUnhighlighted(List.of(storyId));
    }

    // ------------------------------------------------------------------ helpers

    private StoryHighlightEntity requireOwn(NexoraPrincipal actor, UUID highlightId) {
        return highlights.findById(highlightId)
                .filter(highlight -> highlight.getOwnerId().equals(actor.userId()))
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.STORY_NOT_FOUND));
    }

    private StoryEntity requireOwnStory(NexoraPrincipal actor, UUID storyId) {
        return stories.findAnyById(storyId)
                .filter(story -> story.getAuthorId().equals(actor.userId()))
                .filter(story -> !story.isDeleted())
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.STORY_NOT_FOUND));
    }

    /**
     * Keeps a story's media claimed. Idempotent for an asset still attached to the story; re-claims one the
     * archive worker released but the reaper has not yet collected.
     */
    private void retainMedia(StoryEntity story) {
        if (story.getMediaAssetId() == null) {
            return;
        }
        List<UUID> attached = media.attach(story.getAuthorId(), MediaAccess.AttachmentTarget.STORY, story.getId(),
                List.of(story.getMediaAssetId()));
        if (attached.isEmpty()) {
            throw NexoraException.validation("storyId", "MEDIA_GONE",
                    "This story's photo or video is no longer available, so it can't be highlighted.");
        }
    }

    /** Releases the media of archived stories that are no longer in any highlight. */
    private void releaseUnhighlighted(Collection<UUID> storyIds) {
        if (storyIds.isEmpty()) {
            return;
        }
        Set<UUID> stillHighlighted = new HashSet<>(items.findHighlightedAmong(storyIds));
        for (UUID storyId : storyIds) {
            if (stillHighlighted.contains(storyId)) {
                continue;
            }
            stories.findAnyById(storyId)
                    .filter(StoryEntity::isArchived)
                    .filter(story -> story.getMediaAssetId() != null)
                    .ifPresent(story -> media.detachAll(MediaAccess.AttachmentTarget.STORY, story.getId()));
        }
    }

    private void compactOwner(UUID ownerId) {
        List<StoryHighlightEntity> remaining = highlights.findByOwner(ownerId,
                Limit.of(StoryHighlightRules.MAX_HIGHLIGHTS_PER_OWNER));
        for (int i = 0; i < remaining.size(); i++) {
            remaining.get(i).moveTo(i);
        }
        highlights.saveAll(remaining);
    }

    private StoryHighlightView ownerView(NexoraPrincipal owner, StoryHighlightEntity highlight) {
        return project(owner, highlight.getOwnerId(), List.of(highlight)).getFirst();
    }

    /**
     * Projects a row of highlights for one viewer in a fixed number of queries: items, stories, labels, media.
     * Highlights the viewer can see nothing of are dropped for everybody but the owner.
     */
    private List<StoryHighlightView> project(NexoraPrincipal viewer, UUID ownerId,
                                             List<StoryHighlightEntity> rows) {
        if (rows.isEmpty()) {
            return List.of();
        }
        boolean isOwner = ownerId.equals(viewer.userId());
        List<StoryHighlightEntity> admitted = isOwner ? rows : rows.stream()
                .filter(highlight -> visibility.audienceAdmits(viewer, ownerId, highlight.getAudience()))
                .toList();
        if (admitted.isEmpty()) {
            return List.of();
        }

        Map<UUID, List<StoryHighlightItemEntity>> itemsByHighlight = new LinkedHashMap<>();
        items.findByHighlights(admitted.stream().map(StoryHighlightEntity::getId).toList())
                .forEach(item -> itemsByHighlight.computeIfAbsent(item.getHighlightId(), key -> new ArrayList<>())
                        .add(item));
        Set<UUID> storyIds = new LinkedHashSet<>();
        itemsByHighlight.values().forEach(list -> list.forEach(item -> storyIds.add(item.getStoryId())));
        Map<UUID, StoryEntity> storiesById = new LinkedHashMap<>();
        if (!storyIds.isEmpty()) {
            stories.findAllById(storyIds).forEach(story -> storiesById.put(story.getId(), story));
        }

        Map<UUID, List<StoryEntity>> visibleByHighlight = new LinkedHashMap<>();
        List<StoryEntity> covers = new ArrayList<>();
        for (StoryHighlightEntity highlight : admitted) {
            List<StoryEntity> ordered = itemsByHighlight.getOrDefault(highlight.getId(), List.of()).stream()
                    .map(item -> storiesById.get(item.getStoryId()))
                    .filter(java.util.Objects::nonNull)
                    .toList();
            List<StoryEntity> visible = visibility.visibleInHighlight(viewer, ownerId, highlight.getAudience(),
                    ordered);
            visibleByHighlight.put(highlight.getId(), visible);
            StoryEntity cover = cover(highlight, visible);
            if (cover != null) {
                covers.add(cover);
            }
        }
        Map<UUID, MediaView> rendered = renderCovers(covers);

        List<StoryHighlightView> out = new ArrayList<>(admitted.size());
        for (StoryHighlightEntity highlight : admitted) {
            List<StoryEntity> visible = visibleByHighlight.get(highlight.getId());
            if (visible.isEmpty() && !isOwner) {
                continue;
            }
            out.add(view(viewer, highlight, visible, rendered));
        }
        return List.copyOf(out);
    }

    private List<StoryEntity> visibleItems(NexoraPrincipal viewer, StoryHighlightEntity highlight,
                                           List<StoryHighlightItemEntity> rows) {
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, StoryEntity> byId = new LinkedHashMap<>();
        stories.findAllById(rows.stream().map(StoryHighlightItemEntity::getStoryId).toList())
                .forEach(story -> byId.put(story.getId(), story));
        List<StoryEntity> ordered = rows.stream()
                .map(item -> byId.get(item.getStoryId()))
                .filter(java.util.Objects::nonNull)
                .toList();
        return visibility.visibleInHighlight(viewer, highlight.getOwnerId(), highlight.getAudience(), ordered);
    }

    /** The chosen cover if the viewer may see it, otherwise the first story they may see. */
    static StoryEntity cover(StoryHighlightEntity highlight, List<StoryEntity> visible) {
        if (visible.isEmpty()) {
            return null;
        }
        if (highlight.getCoverStoryId() != null) {
            for (StoryEntity story : visible) {
                if (story.getId().equals(highlight.getCoverStoryId())) {
                    return story;
                }
            }
        }
        return visible.getFirst();
    }

    /** Renders cover assets keyed by story id, in one call. */
    private Map<UUID, MediaView> renderCovers(List<StoryEntity> covers) {
        Map<UUID, UUID> assetByStory = new LinkedHashMap<>();
        for (StoryEntity story : covers) {
            if (story != null && story.getMediaAssetId() != null) {
                assetByStory.put(story.getId(), story.getMediaAssetId());
            }
        }
        if (assetByStory.isEmpty()) {
            return Map.of();
        }
        Map<UUID, MediaView> byAsset = media.renderAll(new LinkedHashSet<>(assetByStory.values()));
        Map<UUID, MediaView> byStory = new LinkedHashMap<>();
        assetByStory.forEach((storyId, assetId) -> {
            MediaView view = byAsset.get(assetId);
            if (view != null) {
                byStory.put(storyId, view);
            }
        });
        return byStory;
    }

    private StoryHighlightView view(NexoraPrincipal viewer, StoryHighlightEntity highlight,
                                    List<StoryEntity> visible, Map<UUID, MediaView> renderedByStory) {
        boolean isOwner = highlight.getOwnerId().equals(viewer.userId());
        StoryEntity cover = cover(highlight, visible);
        StoryHighlightView.Cover coverView = cover == null ? null : new StoryHighlightView.Cover(
                cover.getId(), cover.getKind(), renderedByStory.get(cover.getId()), cover.getBackground());
        return new StoryHighlightView(highlight.getId(), highlight.getOwnerId(), highlight.getTitle(),
                highlight.getPosition(), isOwner ? highlight.getAudience() : null, visible.size(), coverView,
                highlight.getCreatedAt(), highlight.getUpdatedAt());
    }

    // ------------------------------------------------------------------ commands

    /**
     * @param audience     null means {@code FOLLOWERS}
     * @param coverStoryId must be one of {@code storyIds}; null means the first story the viewer may see
     */
    public record CreateCommand(String title, Audience audience, List<UUID> storyIds, UUID coverStoryId) {
    }

    /**
     * @param clearCover true resets the cover to "first visible story", and wins over {@code coverStoryId}
     */
    public record UpdateCommand(String title, Audience audience, UUID coverStoryId, Boolean clearCover) {
    }
}
