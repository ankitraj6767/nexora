package com.nexora.platform.i18n;

import java.util.List;
import java.util.Locale;
import java.util.Optional;

/**
 * The locales Nexora serves copy in, and the only place that list exists.
 *
 * <h2>Why an enum and not a configuration property</h2>
 * A supported locale is not an operational knob — it is a claim that translated copy exists. Making it
 * configurable means somebody can add {@code fr} to a list and have the application answer French
 * requests with English text and no error anywhere. Here, adding a constant without adding the matching
 * {@code errors_<tag>.properties} fails {@code ErrorCopyCoverageTest}, so the list and the translations
 * cannot drift apart.
 *
 * <h2>Region variants</h2>
 * {@code en} and {@code en-IN} are both present deliberately. Spelling and number formatting differ, and
 * a person in India asking for {@code en-IN} should not be silently served {@code en-US} conventions.
 * The bundles fall back {@code en-IN → en}, so a variant only needs the keys where it actually differs.
 *
 * <h2>Why {@code en-IN} is the default and not {@code en}</h2>
 * The first market is India ({@code docs/product/PRD.md} §2). A default is a guess about who is
 * calling, so it should be a guess about the majority rather than the alphabetically-first option.
 */
public enum SupportedLocale {

    /** English, no region. The base bundle every other English variant falls back to. */
    ENGLISH("en"),

    /** English as written for India. The product default. */
    ENGLISH_INDIA("en-IN"),

    /** Hindi, no region. */
    HINDI("hi"),

    /** Hindi as written for India. */
    HINDI_INDIA("hi-IN");

    /**
     * The locale used when nothing else resolves.
     *
     * <p>Never the JVM default. A JVM default is a property of the machine the process happens to be
     * running on, which makes the copy a person receives depend on how a container was built — a class
     * of bug that only appears when a base image changes.
     */
    public static final SupportedLocale DEFAULT = ENGLISH_INDIA;

    private final String tag;
    private final Locale locale;

    SupportedLocale(String tag) {
        this.tag = tag;
        this.locale = Locale.forLanguageTag(tag);
    }

    public String tag() {
        return tag;
    }

    public Locale locale() {
        return locale;
    }

    /** Every supported locale as a {@link Locale}, in declaration order. */
    public static List<Locale> locales() {
        return java.util.Arrays.stream(values()).map(SupportedLocale::locale).toList();
    }

    /**
     * Resolves a stored preference or header value, tolerating case and underscore forms.
     *
     * <p>Matches on the exact tag first and the language subtag second, so {@code hi-Latn-IN} — a real
     * value a browser can send — resolves to Hindi rather than falling through to the default. An
     * unrecognised value returns empty rather than throwing: this parses input from clients and from a
     * database column written by an older release, and neither is worth a 500.
     */
    public static Optional<SupportedLocale> parse(String value) {
        if (value == null || value.isBlank()) {
            return Optional.empty();
        }
        String normalised = value.trim().replace('_', '-');

        for (SupportedLocale candidate : values()) {
            if (candidate.tag.equalsIgnoreCase(normalised)) {
                return Optional.of(candidate);
            }
        }

        // Fall back to the language subtag. Deliberately after the exact pass, so "en-IN" cannot be
        // captured by "en" before its own constant is considered.
        String language = Locale.forLanguageTag(normalised).getLanguage();
        if (language.isBlank()) {
            return Optional.empty();
        }
        for (SupportedLocale candidate : values()) {
            if (candidate.locale.getLanguage().equals(language)) {
                return Optional.of(candidate);
            }
        }
        return Optional.empty();
    }

    /** True when the tag names a locale we actually hold copy for. */
    public static boolean isSupported(String value) {
        return parse(value).isPresent();
    }
}
