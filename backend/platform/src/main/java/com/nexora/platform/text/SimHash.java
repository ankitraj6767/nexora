package com.nexora.platform.text;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * 64-bit SimHash for near-duplicate detection.
 *
 * <h2>What it is for</h2>
 * Spam rings post the same text from many accounts with small mutations — a changed emoji, a swapped
 * synonym, inserted zero-width characters. A cryptographic digest is useless for that: one character
 * changes every bit. SimHash is a <em>locality-sensitive</em> hash, so similar documents produce hashes
 * that differ in few bits, and "how similar" becomes a Hamming distance you can index and threshold.
 *
 * <h2>What it is not for</h2>
 * Not security. SimHash is trivially collidable on purpose — that is the entire point — so it must never
 * gate anything, deduplicate anything irreversibly, or be treated as an identifier. It produces a
 * <em>signal</em> for the moderation queue and nothing more.
 *
 * <h2>Why 3-shingles of normalised words</h2>
 * Single words lose order, so "buy cheap pills" and "pills cheap buy" would collide — and word-order
 * shuffling is exactly one of the mutations being detected. Character shingles are order-sensitive but
 * dominated by common substrings across languages. Overlapping 3-word shingles keep local order while
 * staying robust to an inserted or removed word, and they behave sensibly on the mixed-script text this
 * product actually carries.
 *
 * <p>Normalisation before shingling folds case, collapses whitespace, strips zero-width characters and
 * removes punctuation. Those are precisely the cheap mutations a spammer applies, so folding them is what
 * makes the hash stable under them. Note that this normalisation is for <b>hashing only</b> — the stored
 * body is never rewritten.
 */
public final class SimHash {

    private static final int BITS = 64;
    /** Overlapping word n-grams. Three keeps local order without being brittle. */
    private static final int SHINGLE_SIZE = 3;

    /**
     * Zero-width and directional-control characters.
     *
     * <p>Inserted between letters they are invisible to a reader and change every byte of the text, which
     * makes them the single most common trick for evading exact-match duplicate detection.
     */
    private static final String INVISIBLE = "[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\uFEFF]";

    private SimHash() {
    }

    /**
     * Computes the SimHash of a text.
     *
     * @return the 64-bit hash, or {@code null} for text too short to characterise. Null rather than 0
     *         because 0 is a legitimate hash value, and a sentinel that collides with a real result would
     *         make every short post look like a duplicate of every other
     */
    public static Long of(String text) {
        if (text == null) {
            return null;
        }
        String[] words = normalise(text).split(" ");
        if (words.length == 0 || (words.length == 1 && words[0].isEmpty())) {
            return null;
        }

        Map<String, Integer> shingles = shingle(words);
        if (shingles.isEmpty()) {
            return null;
        }

        // One weighted vote per bit position. A bit set in a shingle's digest votes up, a clear bit votes
        // down, and each vote is weighted by how often the shingle occurs.
        int[] votes = new int[BITS];
        for (Map.Entry<String, Integer> entry : shingles.entrySet()) {
            long digest = hash64(entry.getKey());
            int weight = entry.getValue();
            for (int bit = 0; bit < BITS; bit++) {
                if (((digest >>> bit) & 1L) == 1L) {
                    votes[bit] += weight;
                } else {
                    votes[bit] -= weight;
                }
            }
        }

        long result = 0L;
        for (int bit = 0; bit < BITS; bit++) {
            if (votes[bit] > 0) {
                result |= (1L << bit);
            }
        }
        return result;
    }

    /**
     * Hamming distance between two hashes.
     *
     * <p>Distance 0 is an exact match of the normalised text. Under about 4 is "the same message with cheap
     * mutations"; above roughly 12 the two are unrelated. Those thresholds are empirical and belong in
     * configuration rather than baked in here, because the right cut-off depends on typical post length.
     */
    public static int distance(long a, long b) {
        return Long.bitCount(a ^ b);
    }

    /** Whether two hashes are within {@code maxDistance} bits. */
    public static boolean similar(long a, long b, int maxDistance) {
        return distance(a, b) <= maxDistance;
    }

    /**
     * Folds away the mutations this hash is meant to be blind to.
     *
     * <p>Lower-cases, removes invisible characters, strips punctuation and collapses whitespace. Applied to
     * a copy for hashing; the stored text is untouched.
     */
    static String normalise(String text) {
        return text
                .toLowerCase(Locale.ROOT)
                .replaceAll(INVISIBLE, "")
                // Keep letters, digits and marks from every script. \p{L} covers Devanagari and CJK, and
                // \p{M} keeps combining marks attached rather than dropping them and mangling the word.
                .replaceAll("[^\\p{L}\\p{N}\\p{M}\\s]", " ")
                .replaceAll("\\s+", " ")
                .strip();
    }

    /** Overlapping word n-grams with occurrence counts. Falls back to single words for short texts. */
    private static Map<String, Integer> shingle(String[] words) {
        Map<String, Integer> counts = new HashMap<>();
        if (words.length < SHINGLE_SIZE) {
            for (String word : words) {
                if (!word.isEmpty()) {
                    counts.merge(word, 1, Integer::sum);
                }
            }
            return counts;
        }
        for (int i = 0; i + SHINGLE_SIZE <= words.length; i++) {
            String shingle = String.join(" ", java.util.Arrays.copyOfRange(words, i, i + SHINGLE_SIZE));
            counts.merge(shingle, 1, Integer::sum);
        }
        return counts;
    }

    /**
     * 64 bits from a SHA-256 digest.
     *
     * <p>A well-distributed hash matters here: SimHash's quality depends on the per-shingle bits being
     * independent, and a weak hash (a naive {@code String.hashCode}, which is heavily biased in its low
     * bits) produces vectors that cluster and a hash that cannot distinguish anything.
     */
    private static long hash64(String value) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(value.getBytes(StandardCharsets.UTF_8));
            long result = 0L;
            for (int i = 0; i < 8; i++) {
                result = (result << 8) | (digest[i] & 0xFFL);
            }
            return result;
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
