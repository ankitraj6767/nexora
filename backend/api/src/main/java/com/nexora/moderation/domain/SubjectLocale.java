package com.nexora.moderation.domain;

import com.nexora.identity.api.AccountDirectory;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * A case subject's declared country and language, normalised to what {@code moderation_case} stores and the queue
 * filters compare against (V1067).
 *
 * <p>Both values come from the account's own settings through {@link AccountDirectory}; neither is inferred. A value
 * that does not normalise cleanly is dropped rather than guessed at, so a case with an odd locale simply matches no
 * language filter instead of matching the wrong one.
 *
 * @param country  ISO-3166 alpha-2, upper case, or null
 * @param language the primary language subtag of the locale, lower case ({@code hi} for {@code hi-IN}), or null
 */
public record SubjectLocale(String country, String language) {

    public static final SubjectLocale UNKNOWN = new SubjectLocale(null, null);

    private static final Pattern COUNTRY = Pattern.compile("^[A-Z]{2}$");
    private static final Pattern LANGUAGE = Pattern.compile("^[a-z]{2,3}$");

    /** From an account, or {@link #UNKNOWN} when there is none. */
    public static SubjectLocale of(AccountDirectory.Account account) {
        return account == null ? UNKNOWN : of(account.countryCode(), account.locale());
    }

    /**
     * @param countryCode as stored on the account; may be null or lower case
     * @param locale      a BCP-47 tag or a POSIX-style one ({@code hi-IN}, {@code pt_BR}); may be null
     */
    public static SubjectLocale of(String countryCode, String locale) {
        return new SubjectLocale(country(countryCode), language(locale));
    }

    /** A country filter or column value, or null when it is not an ISO-3166 alpha-2 code. */
    public static String country(String raw) {
        if (raw == null) {
            return null;
        }
        String value = raw.strip().toUpperCase(Locale.ROOT);
        return COUNTRY.matcher(value).matches() ? value : null;
    }

    /** The primary language subtag of a locale or a bare language, or null when there is none. */
    public static String language(String raw) {
        if (raw == null) {
            return null;
        }
        String value = raw.strip();
        int cut = indexOfSeparator(value);
        String primary = (cut < 0 ? value : value.substring(0, cut)).toLowerCase(Locale.ROOT);
        return LANGUAGE.matcher(primary).matches() ? primary : null;
    }

    private static int indexOfSeparator(String value) {
        int dash = value.indexOf('-');
        int underscore = value.indexOf('_');
        if (dash < 0) {
            return underscore;
        }
        return underscore < 0 ? dash : Math.min(dash, underscore);
    }
}
