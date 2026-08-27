package com.nexora.identity.domain;

import java.text.Normalizer;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Handle validation and confusable-skeleton computation.
 *
 * <h2>Why handles are ASCII-only</h2>
 * Nexora supports Unicode content everywhere — post bodies, display names, hashtags, community names.
 * Handles are the deliberate exception, restricted to {@code [a-z0-9_.]}
 * ({@code CANONICAL_DECISIONS.md} §1).
 *
 * <p>The reason is impersonation. A handle is an <em>identity claim</em>: it is what a user types to
 * find someone and what they read to confirm they are in the right conversation. Unicode makes
 * visually-identical handles trivial — Cyrillic {@code а} for Latin {@code a}, Greek {@code ο} for
 * {@code o} — and a person cannot tell them apart at 14 px on a phone. Display names carry the
 * expressive weight instead, where a lookalike is a nuisance rather than a credential.
 *
 * <h2>The skeleton</h2>
 * Even within ASCII there are confusable pairs: {@code rn}/{@code m}, {@code l}/{@code 1}/{@code I},
 * {@code 0}/{@code O}. The skeleton folds these to a canonical form and is stored in a unique column,
 * so {@code @nexora_he1p} cannot be registered alongside {@code @nexora_help}
 * ({@code THREAT_MODEL.md} T-30).
 */
public final class HandleNormaliser {

    public static final int MIN_LENGTH = 3;
    public static final int MAX_LENGTH = 24;

    private static final Pattern VALID_HANDLE =
            Pattern.compile("^[a-z0-9][a-z0-9_.]{1,22}[a-z0-9]$");

    /**
     * Single characters that are routinely mistaken for one another at small sizes.
     *
     * <p>Folding is intentionally aggressive. A false collision costs one user a preferred handle and
     * shows them a suggestion; a missed collision costs a real person an impersonator.
     */
    private static final Map<Character, Character> CONFUSABLES = Map.ofEntries(
            Map.entry('0', 'o'),
            Map.entry('1', 'l'),
            Map.entry('i', 'l'),
            Map.entry('!', 'l'),
            Map.entry('|', 'l'),
            Map.entry('5', 's'),
            Map.entry('$', 's'),
            Map.entry('2', 'z'),
            Map.entry('8', 'b'),
            Map.entry('6', 'g'),
            Map.entry('9', 'g'),
            Map.entry('4', 'a'),
            Map.entry('@', 'a'),
            Map.entry('3', 'e'),
            Map.entry('7', 't'),
            Map.entry('+', 't'),
            Map.entry('.', '_'),
            Map.entry('-', '_'));

    private HandleNormaliser() {
    }

    /** Validates against the canonical rule. */
    public static boolean isValid(String handle) {
        if (handle == null) {
            return false;
        }
        String candidate = handle.toLowerCase(Locale.ROOT);
        return candidate.length() >= MIN_LENGTH
                && candidate.length() <= MAX_LENGTH
                && VALID_HANDLE.matcher(candidate).matches()
                // A doubled separator is how "nexora..help" masquerades as "nexora.help".
                && !candidate.contains("..")
                && !candidate.contains("__")
                && !candidate.contains("._")
                && !candidate.contains("_.");
    }

    /** Lower-cases and trims. Does not validate. */
    public static String normalise(String handle) {
        return handle == null ? null : handle.trim().toLowerCase(Locale.ROOT);
    }

    /**
     * Computes the confusable skeleton.
     *
     * <p>Steps, in order:
     * <ol>
     *   <li>NFKD-normalise and strip combining marks, so {@code é} folds to {@code e}.</li>
     *   <li>Fold multi-character confusables ({@code rn} → {@code m}, {@code vv} → {@code w}) before
     *       single characters, because doing it the other way round misses them.</li>
     *   <li>Fold single-character confusables.</li>
     *   <li>Collapse runs of the same character, so {@code nexoora} and {@code nexora} collide.</li>
     * </ol>
     */
    public static String skeleton(String handle) {
        if (handle == null || handle.isBlank()) {
            return "";
        }

        String working = Normalizer.normalize(handle.trim().toLowerCase(Locale.ROOT), Normalizer.Form.NFKD)
                .replaceAll("\\p{M}+", "");

        // Multi-character folds first.
        working = working
                .replace("rn", "m")
                .replace("vv", "w")
                .replace("cl", "d")
                .replace("nn", "m");

        StringBuilder folded = new StringBuilder(working.length());
        for (char ch : working.toCharArray()) {
            folded.append(CONFUSABLES.getOrDefault(ch, ch));
        }

        // Collapse repeats.
        StringBuilder result = new StringBuilder(folded.length());
        char previous = 0;
        for (int i = 0; i < folded.length(); i++) {
            char ch = folded.charAt(i);
            if (ch != previous) {
                result.append(ch);
                previous = ch;
            }
        }

        return result.toString();
    }

    /**
     * Suggests available-looking alternatives for a taken handle.
     *
     * <p>Deliberately avoids appending a bare number: {@code @priya1}, {@code @priya2} is the pattern
     * spam farms use and the pattern users find unsatisfying. Suffixes are short, pronounceable and
     * varied instead.
     */
    public static java.util.List<String> suggestions(String desired) {
        String base = normalise(desired);
        if (base == null || base.isBlank()) {
            return java.util.List.of();
        }
        String trimmed = base.length() > MAX_LENGTH - 4 ? base.substring(0, MAX_LENGTH - 4) : base;
        return java.util.List.of(
                trimmed + "_hq",
                "the" + trimmed,
                trimmed + "_x",
                trimmed + "_official".substring(0, Math.min(9, MAX_LENGTH - trimmed.length())));
    }
}
