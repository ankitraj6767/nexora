package com.nexora.stories.domain;

import com.nexora.platform.error.NexoraException;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * The per-kind shape of a sticker payload, checked before anything is written.
 *
 * <h2>Why the payload is rebuilt rather than passed through</h2>
 * {@link StoryStickerEntity} stores the payload as open JSON on purpose — a sticker set changes with the design,
 * not the data model. That openness is exactly why the write path must not store what the client sent verbatim:
 * a {@code MENTION} carrying an arbitrary {@code handle} next to somebody else's {@code userId} would render one
 * person's name over another's account, and a {@code POLL} with forty options is a frame nobody can read. So
 * for the two kinds with behaviour attached — a mention notifies, a poll takes votes — the payload is rebuilt
 * from validated fields only, and anything else the client put there is dropped.
 *
 * <p>The mention's display handle is not taken from the client at all; the service resolves it from the account
 * directory after this class has checked the id is well-formed.
 *
 * <p>No Spring, no repositories: pure rules, so a unit test can enumerate them.
 */
public final class StoryStickerRules {

    /** Longest poll question, in code points. Two lines on a phone frame. */
    public static final int POLL_QUESTION_MAX = 80;

    /** Longest poll option, in code points. One button's width. */
    public static final int POLL_OPTION_MAX = 30;

    /** Fewest options a poll may have. One option is a statement, not a question. */
    public static final int POLL_OPTIONS_MIN = 2;

    /** Most options a poll may have. Matches {@code stories_poll_vote_option_range}. */
    public static final int POLL_OPTIONS_MAX = 4;

    /** Polls per story. Two polls on one frame split the tap target and neither gets answered. */
    public static final int POLLS_PER_STORY_MAX = 1;

    /** Serialised payload ceiling for the open kinds, so a label cannot carry a document. */
    public static final int OPEN_PAYLOAD_MAX_CHARS = 1024;

    private StoryStickerRules() {
    }

    /**
     * Parses a sticker kind.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code stickers.kind}, {@code UNSUPPORTED})
     */
    public static StoryStickerEntity.StickerKind kindOf(String kind) {
        if (kind == null || !StoryStickerEntity.StickerKind.NAMES.contains(kind)) {
            throw NexoraException.validation("stickers.kind", "UNSUPPORTED",
                    "That sticker type isn't available.");
        }
        return StoryStickerEntity.StickerKind.valueOf(kind);
    }

    /**
     * Checks the set as a whole: the per-story poll ceiling.
     *
     * @throws NexoraException {@code VALIDATION_FAILED} ({@code stickers}, {@code TOO_MANY_POLLS})
     */
    public static void checkSet(List<StoryStickerEntity.StickerKind> kinds) {
        long polls = kinds.stream().filter(kind -> kind == StoryStickerEntity.StickerKind.POLL).count();
        if (polls > POLLS_PER_STORY_MAX) {
            throw NexoraException.validation("stickers", "TOO_MANY_POLLS",
                    "A story can carry one poll.");
        }
    }

    /**
     * Validates and normalises one payload.
     *
     * @return the payload to store. For {@code MENTION} it holds only {@code userId}; the caller adds the
     *         resolved {@code handle}. For {@code POLL} it holds {@code question} and {@code options}, trimmed
     * @throws NexoraException {@code VALIDATION_FAILED} naming the offending field
     */
    public static Map<String, Object> normalise(StoryStickerEntity.StickerKind kind, Map<String, Object> payload,
                                                double positionX, double positionY) {
        if (!Double.isFinite(positionX) || !Double.isFinite(positionY)) {
            throw NexoraException.validation("stickers.position", "INVALID",
                    "We couldn't place that sticker.");
        }
        Map<String, Object> source = payload == null ? Map.of() : payload;
        return switch (kind) {
            case MENTION -> mention(source);
            case POLL -> poll(source);
            default -> source;
        };
    }

    /** The mentioned account id, or null when the payload has none. Accepts only a well-formed UUID. */
    public static UUID mentionedUserId(Map<String, Object> payload) {
        if (payload == null) {
            return null;
        }
        Object value = payload.get("userId");
        if (value == null) {
            return null;
        }
        try {
            return UUID.fromString(value.toString());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** The options a stored poll payload carries, or an empty list when it is not a poll. */
    public static List<String> pollOptions(Map<String, Object> payload) {
        if (payload == null || !(payload.get("options") instanceof List<?> raw)) {
            return List.of();
        }
        List<String> options = new ArrayList<>(raw.size());
        for (Object option : raw) {
            if (option != null) {
                options.add(option.toString());
            }
        }
        return List.copyOf(options);
    }

    // ------------------------------------------------------------------ kinds

    private static Map<String, Object> mention(Map<String, Object> source) {
        UUID userId = mentionedUserId(source);
        if (userId == null) {
            throw NexoraException.validation("stickers.payload.userId", "REQUIRED",
                    "Choose who to mention.");
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("userId", userId.toString());
        return out;
    }

    private static Map<String, Object> poll(Map<String, Object> source) {
        String question = trimmed(source.get("question"));
        if (question == null) {
            throw NexoraException.validation("stickers.payload.question", "REQUIRED",
                    "Ask a question for your poll.");
        }
        if (question.codePointCount(0, question.length()) > POLL_QUESTION_MAX) {
            throw NexoraException.validation("stickers.payload.question", "TOO_LONG",
                    "A poll question is at most %d characters.".formatted(POLL_QUESTION_MAX));
        }
        if (!(source.get("options") instanceof List<?> raw)) {
            throw NexoraException.validation("stickers.payload.options", "REQUIRED",
                    "Add %d to %d answers.".formatted(POLL_OPTIONS_MIN, POLL_OPTIONS_MAX));
        }
        List<String> options = new ArrayList<>(raw.size());
        Set<String> seen = new HashSet<>();
        for (Object candidate : raw) {
            String option = trimmed(candidate);
            if (option == null) {
                throw NexoraException.validation("stickers.payload.options", "BLANK",
                        "Every answer needs some text.");
            }
            if (option.codePointCount(0, option.length()) > POLL_OPTION_MAX) {
                throw NexoraException.validation("stickers.payload.options", "TOO_LONG",
                        "An answer is at most %d characters.".formatted(POLL_OPTION_MAX));
            }
            if (!seen.add(option.toLowerCase(Locale.ROOT))) {
                throw NexoraException.validation("stickers.payload.options", "DUPLICATE",
                        "Each answer must be different.");
            }
            options.add(option);
        }
        if (options.size() < POLL_OPTIONS_MIN || options.size() > POLL_OPTIONS_MAX) {
            throw NexoraException.validation("stickers.payload.options", "COUNT",
                    "Add %d to %d answers.".formatted(POLL_OPTIONS_MIN, POLL_OPTIONS_MAX));
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("question", question);
        out.put("options", List.copyOf(options));
        return out;
    }

    private static String trimmed(Object value) {
        if (!(value instanceof String text)) {
            return null;
        }
        String trimmed = text.strip();
        return trimmed.isEmpty() ? null : trimmed;
    }
}
