package com.nexora.identity.domain;

import com.nexora.platform.error.NexoraException;

/**
 * What a changed display name must satisfy.
 *
 * <h2>Registration's rules, plus the invisible characters</h2>
 * Registration accepts a display name that is non-blank, at most 50 characters and surrounding-whitespace-stripped
 * ({@code AuthRequests.RegisterRequest} and {@code AccountDirectoryService#provision}) — no confusable folding, no
 * Unicode normalisation. Those three rules are applied here identically, with the length read from
 * {@code limits.display-name-max-chars} (what {@code /meta/config} publishes) and counted in code points, so an
 * emoji is one character to the server as it is to the person typing it. The column is {@code varchar(50)}, which
 * bounds the configured value from above whatever an operator sets.
 *
 * <p>One rule is added that registration does not have: characters that are invisible, or that reorder the text
 * around them, are refused. A name is rendered beside every post and comment somebody writes, and a right-to-left
 * override or a C0 control in it can make "Nexora Support" display as something else, or push the rest of a
 * notification line out of order. Joiners (U+200C, U+200D) are deliberately <em>not</em> refused — Persian and the
 * Indic scripts need the first, and every multi-person emoji needs the second.
 *
 * <p>Confusables are not folded, matching registration: a display name is not unique and is not an identifier, and
 * the handle — which is both — already carries the skeleton check. Folding a name would change what the person
 * wrote.
 */
public final class DisplayNames {

    /** {@code identity_user.display_name} is {@code varchar(50)}. */
    public static final int COLUMN_MAX = 50;

    private DisplayNames() {
    }

    /**
     * Strips and validates.
     *
     * @param configuredMax {@code limits.display-name-max-chars}; clamped to {@link #COLUMN_MAX}
     * @return the name to store
     * @throws NexoraException {@code VALIDATION_FAILED} on field {@code displayName} with code {@code BLANK},
     *         {@code TOO_LONG} or {@code INVALID_CHARACTERS}
     */
    public static String normalise(String raw, int configuredMax) {
        String name = raw == null ? "" : raw.strip();
        if (name.isEmpty()) {
            throw NexoraException.validation("displayName", "BLANK", "Enter a name to show on your profile.");
        }
        int max = Math.min(Math.max(configuredMax, 1), COLUMN_MAX);
        if (name.codePointCount(0, name.length()) > max) {
            throw NexoraException.validation("displayName", "TOO_LONG",
                    "Names can be up to " + max + " characters.");
        }
        if (name.codePoints().anyMatch(DisplayNames::isRefused)) {
            throw NexoraException.validation("displayName", "INVALID_CHARACTERS",
                    "Names can't contain hidden or formatting characters.");
        }
        return name;
    }

    /** Whether a code point is invisible or reorders its neighbours. Package-private for the test. */
    static boolean isRefused(int codePoint) {
        int type = Character.getType(codePoint);
        if (type == Character.CONTROL                 // C0/C1, including tab and newline
                || type == Character.LINE_SEPARATOR   // U+2028
                || type == Character.PARAGRAPH_SEPARATOR
                || type == Character.UNASSIGNED
                || type == Character.PRIVATE_USE
                || type == Character.SURROGATE) {     // a lone half, which String.strip leaves in place
            return true;
        }
        return (codePoint >= 0x202A && codePoint <= 0x202E)  // bidi embeddings and overrides
                || (codePoint >= 0x2066 && codePoint <= 0x2069)  // bidi isolates
                || codePoint == 0x200B                           // zero width space
                || codePoint == 0x200E || codePoint == 0x200F    // LRM / RLM
                || codePoint == 0x061C                           // Arabic letter mark
                || (codePoint >= 0x2060 && codePoint <= 0x2064)  // word joiner, invisible operators
                || codePoint == 0xFEFF                           // BOM / zero width no-break space
                || codePoint == 0x00AD                           // soft hyphen
                || codePoint == 0x115F || codePoint == 0x1160    // Hangul fillers render blank
                || codePoint == 0x3164 || codePoint == 0xFFA0;
    }
}
