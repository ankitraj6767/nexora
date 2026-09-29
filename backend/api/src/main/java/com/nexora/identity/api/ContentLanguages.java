package com.nexora.identity.api;

import com.nexora.platform.error.NexoraException;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * The languages somebody wants to read posts in (brief §7, §56): the closed list, and the rule for a stored value.
 *
 * <h2>Why a closed list, and why primary subtags only</h2>
 * The value is a reading preference, compared against the {@code language} a post carries — and a post's language is
 * whatever its author's client sent, often with a region ({@code hi-IN}). Comparing on the primary subtag makes
 * {@code hi} match {@code hi-IN} and {@code hi}, which is what a reader means: nobody reads "Hindi, but only the
 * Indian variety". A closed list keeps typos and private-use tags out of a column that ranking reads, and is what the
 * clients' pickers show — {@code apps/web/src/lib/content-languages.ts} and
 * {@code apps/mobile/lib/src/models/account_preferences.dart} mirror {@link #SUPPORTED} and must be kept in step.
 *
 * <p>Not the interface locale ({@code identity_user.locale}): that decides which language the product's own words are
 * written in, and a bilingual reader may want the app in English and posts in Hindi and Tamil.
 */
public final class ContentLanguages {

    /** Most languages one account may list. Ten covers every multilingual reader we know of. */
    public static final int MAX = 10;

    /**
     * ISO-639-1 codes offered. The languages of the markets the product serves first (India's scheduled languages
     * with a two-letter code, then South Asia), then the most widely read languages elsewhere.
     */
    public static final List<String> SUPPORTED = List.of(
            "en", "hi", "bn", "ta", "te", "mr", "gu", "kn", "ml", "pa", "or", "as", "ur", "ne", "si",
            "ar", "fa", "he", "tr", "es", "pt", "fr", "de", "it", "nl", "pl", "ru", "uk", "ro", "el",
            "sv", "id", "ms", "tl", "th", "vi", "zh", "ja", "ko", "sw");

    private static final Set<String> SUPPORTED_SET = Set.copyOf(SUPPORTED);

    private ContentLanguages() {
    }

    /**
     * The primary subtag of a BCP-47 tag, lower-cased: {@code hi-IN} → {@code hi}, {@code PT_br} → {@code pt}.
     * Null for null or blank input. Does not check the list — a post may be in any language.
     */
    public static String primarySubtag(String tag) {
        if (tag == null) {
            return null;
        }
        String trimmed = tag.strip();
        if (trimmed.isEmpty()) {
            return null;
        }
        int cut = -1;
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (c == '-' || c == '_') {
                cut = i;
                break;
            }
        }
        String primary = cut < 0 ? trimmed : trimmed.substring(0, cut);
        return primary.isEmpty() ? null : primary.toLowerCase(Locale.ROOT);
    }

    public static boolean isSupported(String code) {
        return code != null && SUPPORTED_SET.contains(code);
    }

    /**
     * The value to store for a submitted list: each entry reduced to its primary subtag, duplicates dropped keeping
     * the first (so the order the person chose survives), checked against {@link #SUPPORTED} and {@link #MAX}.
     * An empty list is valid and means "no preference".
     *
     * @throws NexoraException {@code VALIDATION_FAILED} on field {@code contentLanguages}: {@code UNSUPPORTED} for a
     *         code outside the list (including a blank entry), {@code TOO_MANY} for more than {@link #MAX}
     */
    public static List<String> normalise(List<String> raw) {
        if (raw == null) {
            return List.of();
        }
        Set<String> ordered = new LinkedHashSet<>();
        for (String entry : raw) {
            String code = primarySubtag(entry);
            if (!isSupported(code)) {
                throw NexoraException.validation("contentLanguages", "UNSUPPORTED",
                        "Choose languages from the list.");
            }
            ordered.add(code);
        }
        if (ordered.size() > MAX) {
            throw NexoraException.validation("contentLanguages", "TOO_MANY",
                    "Choose up to " + MAX + " languages.");
        }
        return List.copyOf(new ArrayList<>(ordered));
    }
}
