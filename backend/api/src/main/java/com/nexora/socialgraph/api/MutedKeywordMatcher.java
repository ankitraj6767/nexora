package com.nexora.socialgraph.api;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Whole-word, case- and diacritic-insensitive matching of one account's muted keywords against a piece of text.
 *
 * <p>Pure and allocation-bounded, so every surface that honours keyword mutes — comment threads, notifications,
 * and the posts-side {@code MutedKeywordFilter} the feed will consume — applies the same rule rather than each
 * writing its own {@code contains()} and getting a different answer about "cat" in "category".
 *
 * <h2>The rule</h2>
 * <ul>
 *   <li><b>Folding.</b> Compatibility-decomposed (so full-width letters and ligatures fold), Latin/Greek/Cyrillic
 *       combining diacritics removed ("Café" = "cafe"), lower-cased with {@link Locale#ROOT}. Only the combining
 *       <em>diacritical</em> blocks are stripped: the vowel signs of Indic scripts are also combining marks, and
 *       removing them would make distinct Hindi words equal.</li>
 *   <li><b>Whole words.</b> Text is split into words of letters, digits, combining marks and {@code _}. A muted
 *       "cat" matches "Cat!" and "#cat" but never "category" or "#catlover".</li>
 *   <li><b>Hashtags.</b> A plain keyword matches the word and the hashtag. A keyword muted as {@code #tag} matches
 *       only the hashtag. A phrase ("bad day") matches the words in sequence and the joined hashtag
 *       ({@code #badday}).</li>
 * </ul>
 *
 * <h2>Bounded cost</h2>
 * At most {@link #MAX_KEYWORDS} keywords of {@link #MAX_KEYWORD_LENGTH} characters, and at most
 * {@link #MAX_SCANNED_CODE_POINTS} of text are examined. Single words are hash lookups; phrases are indexed by
 * their first word, so the scan is linear in the text with a small constant. No regular expression is built from
 * user input, so there is no backtracking for anybody to exploit.
 *
 * <p>A record so it can sit in an {@code api} package ({@code ApiSurfaceArchTest}); build it with {@link #of}, not the
 * canonical constructor, whose components are the compiled form.
 *
 * @param words              words that match as a word or as a hashtag
 * @param hashtagsOnly       words muted as {@code #tag}: hashtag only
 * @param phrasesByFirstWord multi-word phrases, indexed by their first word
 * @param joinedPhrases      phrases joined, as they would appear as a hashtag
 */
public record MutedKeywordMatcher(Set<String> words, Set<String> hashtagsOnly,
                                  Map<String, List<List<String>>> phrasesByFirstWord, Set<String> joinedPhrases) {

    /** Per-account cap on keyword mutes. The write path refuses beyond it and the readers load no more. */
    public static final int MAX_KEYWORDS = 100;

    /** Same as {@code socialgraph_mute.keyword}. */
    public static final int MAX_KEYWORD_LENGTH = 80;

    /** Text beyond this is not examined. Longer than any post or comment body the product accepts. */
    public static final int MAX_SCANNED_CODE_POINTS = 10_000;

    /** Phrases longer than this are matched on their first {@value} words. */
    public static final int MAX_PHRASE_WORDS = 8;

    /** Matches nothing. What a viewer with no keyword mutes gets, so callers need no null check. */
    public static final MutedKeywordMatcher NONE = new MutedKeywordMatcher(Set.of(), Set.of(), Map.of(), Set.of());

    public MutedKeywordMatcher {
        words = Set.copyOf(words);
        hashtagsOnly = Set.copyOf(hashtagsOnly);
        phrasesByFirstWord = Map.copyOf(phrasesByFirstWord);
        joinedPhrases = Set.copyOf(joinedPhrases);
    }

    /**
     * Compiles a keyword list. Blank or unmatchable entries are ignored; anything past {@link #MAX_KEYWORDS} is
     * ignored too, which only matters for a list that somehow bypassed the write-path cap.
     */
    public static MutedKeywordMatcher of(Collection<String> keywords) {
        if (keywords == null || keywords.isEmpty()) {
            return NONE;
        }
        Set<String> words = new HashSet<>();
        Set<String> hashtagsOnly = new HashSet<>();
        Map<String, List<List<String>>> phrases = new HashMap<>();
        Set<String> joined = new HashSet<>();
        int taken = 0;
        for (String raw : keywords) {
            if (taken >= MAX_KEYWORDS) {
                break;
            }
            if (raw == null || raw.length() > MAX_KEYWORD_LENGTH * 4) {
                continue;
            }
            String stripped = raw.strip();
            boolean hashtagForm = stripped.startsWith("#") || stripped.startsWith("\uFF03");
            List<String> tokens = tokens(fold(stripped), null);
            if (tokens.isEmpty()) {
                continue;
            }
            taken++;
            if (tokens.size() == 1) {
                (hashtagForm ? hashtagsOnly : words).add(tokens.get(0));
            } else {
                List<String> phrase = List.copyOf(tokens.subList(0, Math.min(tokens.size(), MAX_PHRASE_WORDS)));
                phrases.computeIfAbsent(phrase.get(0), k -> new ArrayList<>()).add(phrase);
                joined.add(String.join("", tokens));
            }
        }
        if (taken == 0) {
            return NONE;
        }
        return new MutedKeywordMatcher(Set.copyOf(words), Set.copyOf(hashtagsOnly), Map.copyOf(phrases),
                Set.copyOf(joined));
    }

    /**
     * The stored form of a keyword: folded, words joined by one space, with a leading {@code #} kept for a single
     * hashtag. Null when nothing matchable is left ("!!!", "  ").
     */
    public static String normalise(String raw) {
        if (raw == null) {
            return null;
        }
        String stripped = raw.strip();
        if (stripped.isEmpty()) {
            return null;
        }
        if (stripped.length() > MAX_KEYWORD_LENGTH * 4) {
            // Not worth folding; returned as-is so the caller's length check refuses it.
            return stripped;
        }
        List<String> tokens = tokens(fold(stripped), null);
        if (tokens.isEmpty()) {
            return null;
        }
        boolean hashtagForm = stripped.startsWith("#") || stripped.startsWith("\uFF03");
        return tokens.size() == 1 && hashtagForm ? "#" + tokens.get(0) : String.join(" ", tokens);
    }

    public boolean isEmpty() {
        return words.isEmpty() && hashtagsOnly.isEmpty() && phrasesByFirstWord.isEmpty();
    }

    /** Whether any muted keyword occurs in {@code text} under the rule in the class comment. */
    public boolean matches(String text) {
        if (text == null || text.isEmpty() || isEmpty()) {
            return false;
        }
        String bounded = text.codePointCount(0, text.length()) > MAX_SCANNED_CODE_POINTS
                ? text.substring(0, text.offsetByCodePoints(0, MAX_SCANNED_CODE_POINTS))
                : text;
        Set<String> hashtags = new HashSet<>();
        List<String> tokens = tokens(fold(bounded), hashtags);
        if (tokens.isEmpty()) {
            return false;
        }
        for (String hashtag : hashtags) {
            if (hashtagsOnly.contains(hashtag) || joinedPhrases.contains(hashtag)) {
                return true;
            }
        }
        for (int i = 0; i < tokens.size(); i++) {
            String token = tokens.get(i);
            if (words.contains(token)) {
                return true;
            }
            List<List<String>> candidates = phrasesByFirstWord.get(token);
            if (candidates == null) {
                continue;
            }
            for (List<String> phrase : candidates) {
                if (i + phrase.size() <= tokens.size() && tokens.subList(i, i + phrase.size()).equals(phrase)) {
                    return true;
                }
            }
        }
        return false;
    }

    // ------------------------------------------------------------------ folding and tokenising

    /** NFKD, drop combining diacritics, NFC, lower-case. See the class comment for why only those blocks. */
    static String fold(String text) {
        String decomposed = Normalizer.normalize(text, Normalizer.Form.NFKD);
        StringBuilder kept = new StringBuilder(decomposed.length());
        decomposed.codePoints()
                .filter(cp -> !isCombiningDiacritic(cp))
                .forEach(kept::appendCodePoint);
        return Normalizer.normalize(kept, Normalizer.Form.NFC).toLowerCase(Locale.ROOT);
    }

    private static boolean isCombiningDiacritic(int cp) {
        return (cp >= 0x0300 && cp <= 0x036F)
                || (cp >= 0x1AB0 && cp <= 0x1AFF)
                || (cp >= 0x1DC0 && cp <= 0x1DFF)
                || (cp >= 0x20D0 && cp <= 0x20FF)
                || (cp >= 0xFE20 && cp <= 0xFE2F);
    }

    private static boolean isWordPart(int cp) {
        if (Character.isLetterOrDigit(cp) || cp == '_') {
            return true;
        }
        int type = Character.getType(cp);
        return type == Character.NON_SPACING_MARK || type == Character.COMBINING_SPACING_MARK
                || type == Character.ENCLOSING_MARK;
    }

    /**
     * Splits folded text into words. When {@code hashtags} is not null, words immediately preceded by {@code #}
     * are also added to it.
     */
    private static List<String> tokens(String folded, Set<String> hashtags) {
        List<String> out = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        boolean currentIsHashtag = false;
        int previous = -1;
        int i = 0;
        while (i < folded.length()) {
            int cp = folded.codePointAt(i);
            if (isWordPart(cp)) {
                if (current.isEmpty()) {
                    currentIsHashtag = previous == '#' || previous == 0xFF03;
                }
                current.appendCodePoint(cp);
            } else if (!current.isEmpty()) {
                emit(current, currentIsHashtag, out, hashtags);
            }
            previous = cp;
            i += Character.charCount(cp);
        }
        if (!current.isEmpty()) {
            emit(current, currentIsHashtag, out, hashtags);
        }
        return out;
    }

    private static void emit(StringBuilder current, boolean hashtag, List<String> out, Set<String> hashtags) {
        String word = current.toString();
        out.add(word);
        if (hashtag && hashtags != null) {
            hashtags.add(word);
        }
        current.setLength(0);
    }
}
