package com.nexora.stories.domain;

import com.nexora.platform.error.NexoraException;
import com.nexora.privacy.api.Audience;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * The rules a highlight's shape obeys, as pure functions a unit test can drive.
 *
 * <p>Ordering is dense and zero-based per owner and per highlight. A reorder must name every one of the owner's
 * highlights exactly once: a partial list would leave the unnamed ones with positions that collide with the
 * named ones, and "move the rest to the end" is a guess about intent the client can make explicitly instead.
 */
public final class StoryHighlightRules {

    /** Matches {@code stories_highlight.title}. A ring label under a circle, not a headline. */
    public static final int TITLE_MAX = 40;

    /** Highlights per account. A profile row of more than this is a carousel nobody scrolls to the end of. */
    public static final int MAX_HIGHLIGHTS_PER_OWNER = 100;

    /** Stories per highlight. Matches the live-story ceiling, so a highlight is never longer than a day can be. */
    public static final int MAX_ITEMS_PER_HIGHLIGHT = StoryService.MAX_LIVE_PER_AUTHOR;

    private StoryHighlightRules() {
    }

    /**
     * A title, trimmed and checked.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code title}: {@code REQUIRED}, {@code TOO_LONG},
     *         {@code INVALID})
     */
    public static String title(String requested) {
        String title = requested == null ? "" : requested.strip();
        if (title.isEmpty()) {
            throw NexoraException.validation("title", "REQUIRED", "Give your highlight a name.");
        }
        if (title.codePointCount(0, title.length()) > TITLE_MAX) {
            throw NexoraException.validation("title", "TOO_LONG",
                    "A highlight name is at most %d characters.".formatted(TITLE_MAX));
        }
        if (title.codePoints().anyMatch(Character::isISOControl)) {
            throw NexoraException.validation("title", "INVALID", "A highlight name can't contain line breaks.");
        }
        return title;
    }

    /**
     * The audience, defaulted and checked. Default {@code FOLLOWERS}: a highlight sits on the profile, and the
     * safe default for something that outlives the day is not "everybody".
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code audience}, {@code NOT_PERMITTED})
     */
    public static Audience audience(Audience requested) {
        Audience audience = requested == null ? Audience.FOLLOWERS : requested;
        if (!StoryEntity.audienceIsPermitted(audience)) {
            throw NexoraException.validation("audience", "NOT_PERMITTED",
                    "A highlight can be shared with PUBLIC, FOLLOWERS, FRIENDS or CLOSE_FRIENDS.");
        }
        return audience;
    }

    /**
     * The story ids for a new highlight, de-duplicated in the order given.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code storyIds}: {@code REQUIRED}, {@code TOO_MANY})
     */
    public static List<UUID> initialStories(List<UUID> requested) {
        List<UUID> ids = requested == null
                ? List.of()
                : new ArrayList<>(new LinkedHashSet<>(requested.stream().filter(java.util.Objects::nonNull).toList()));
        if (ids.isEmpty()) {
            throw NexoraException.validation("storyIds", "REQUIRED", "Choose at least one story.");
        }
        if (ids.size() > MAX_ITEMS_PER_HIGHLIGHT) {
            throw NexoraException.validation("storyIds", "TOO_MANY",
                    "A highlight holds at most %d stories.".formatted(MAX_ITEMS_PER_HIGHLIGHT));
        }
        return List.copyOf(ids);
    }

    /**
     * Whether one more highlight fits.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code highlights}, {@code TOO_MANY})
     */
    public static void checkCapacity(long existing) {
        if (existing >= MAX_HIGHLIGHTS_PER_OWNER) {
            throw NexoraException.validation("highlights", "TOO_MANY",
                    "You can have up to %d highlights.".formatted(MAX_HIGHLIGHTS_PER_OWNER));
        }
    }

    /**
     * Whether one more story fits in a highlight.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code storyId}, {@code HIGHLIGHT_FULL})
     */
    public static void checkItemCapacity(long existing) {
        if (existing >= MAX_ITEMS_PER_HIGHLIGHT) {
            throw NexoraException.validation("storyId", "HIGHLIGHT_FULL",
                    "A highlight holds at most %d stories.".formatted(MAX_ITEMS_PER_HIGHLIGHT));
        }
    }

    /**
     * Validates a reorder request against the owner's current highlights.
     *
     * @param current   the owner's highlight ids, in any order
     * @param requested the new order
     * @return {@code requested}, validated; an element's index is its new position
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code highlightIds}: {@code DUPLICATE},
     *         {@code MISMATCH})
     */
    public static List<UUID> reorder(Collection<UUID> current, List<UUID> requested) {
        List<UUID> order = requested == null ? List.of() : requested;
        Set<UUID> seen = new HashSet<>();
        for (UUID id : order) {
            if (id == null || !seen.add(id)) {
                throw NexoraException.validation("highlightIds", "DUPLICATE",
                        "Each highlight can appear once.");
            }
        }
        if (!seen.equals(new HashSet<>(current))) {
            throw NexoraException.validation("highlightIds", "MISMATCH",
                    "List every one of your highlights, once each.");
        }
        return List.copyOf(order);
    }
}
