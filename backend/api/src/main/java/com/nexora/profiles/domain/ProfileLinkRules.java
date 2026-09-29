package com.nexora.profiles.domain;

import com.nexora.platform.error.NexoraException;
import com.nexora.platform.text.PublicWebUrls;
import com.nexora.profiles.api.ProfileView;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

/**
 * What a profile's links may be (V1074). Pure functions, tested without a database.
 *
 * <ul>
 *   <li><b>At most {@value #MAX_LINKS}.</b> Enough for a site, a shop and a few other networks; a profile that is a
 *       wall of links is a spam-distribution surface, not a profile.</li>
 *   <li><b>The URL rule is a page website's</b> — {@link PublicWebUrls#httpOrHttps}: absolute {@code http(s)}, a
 *       dotted host, no credentials, at most 500 characters. One rule for every link a person can put in front of
 *       other people.</li>
 *   <li><b>The label is optional</b>, at most {@value #LABEL_MAX} characters, with no control characters. Blank is
 *       stored as no label, and a client then shows the URL.</li>
 *   <li><b>No duplicates</b> (compared ignoring case). A repeated link is a mistake or padding.</li>
 * </ul>
 */
public final class ProfileLinkRules {

    public static final int MAX_LINKS = 5;
    /** In code points. {@code profiles_link.label} is {@code varchar(60)}; forty keeps a label chip-sized. */
    public static final int LABEL_MAX = 40;

    /** A link as submitted, before validation. */
    public record LinkInput(String url, String label) {
    }

    private ProfileLinkRules() {
    }

    /**
     * The links to store, in the submitted order.
     *
     * <p>An entry with neither a URL nor a label is an empty editor row and is dropped. An empty list clears.
     *
     * @throws NexoraException {@code VALIDATION_FAILED}: {@code links} / {@code TOO_MANY};
     *         {@code links[i].url} / {@code REQUIRED}, {@code INVALID_URL} or {@code DUPLICATE};
     *         {@code links[i].label} / {@code TOO_LONG} or {@code INVALID_CHARACTERS}
     */
    public static List<ProfileView.Link> normalise(List<LinkInput> raw) {
        if (raw == null) {
            return List.of();
        }
        List<ProfileView.Link> links = new ArrayList<>(raw.size());
        Set<String> seen = new HashSet<>();
        for (int i = 0; i < raw.size(); i++) {
            LinkInput input = raw.get(i);
            String url = input == null || input.url() == null ? "" : input.url().strip();
            String label = input == null || input.label() == null ? "" : input.label().strip();
            if (url.isEmpty() && label.isEmpty()) {
                continue;
            }
            String field = "links[" + i + "]";
            if (url.isEmpty()) {
                throw NexoraException.validation(field + ".url", "REQUIRED", "Add the link's address.");
            }
            String valid = PublicWebUrls.httpOrHttps(url).orElseThrow(() -> NexoraException.validation(
                    field + ".url", "INVALID_URL", "Enter the full address, starting with https://."));
            if (!seen.add(valid.toLowerCase(Locale.ROOT))) {
                throw NexoraException.validation(field + ".url", "DUPLICATE", "That link is already on your profile.");
            }
            links.add(new ProfileView.Link(valid, label(field, label)));
        }
        if (links.size() > MAX_LINKS) {
            throw NexoraException.validation("links", "TOO_MANY", "Add up to " + MAX_LINKS + " links.");
        }
        return List.copyOf(links);
    }

    /**
     * The list after a {@code websiteUrl} edit from a client that predates links: the website is the first link.
     *
     * <p>Blank removes the first link; a URL replaces it (dropping its label, which described the old address) or,
     * with no links yet, becomes the only one. A later link with the same address is dropped rather than refused, so
     * promoting a link to first place by typing it into the old single field just works.
     *
     * @throws NexoraException {@code websiteUrl} / {@code INVALID_URL}
     */
    public static List<ProfileView.Link> withWebsite(List<ProfileView.Link> current, String rawWebsite) {
        List<ProfileView.Link> links = new ArrayList<>(current == null ? List.of() : current);
        String website = rawWebsite == null ? "" : rawWebsite.strip();
        if (website.isEmpty()) {
            if (!links.isEmpty()) {
                links.remove(0);
            }
            return List.copyOf(links);
        }
        String valid = PublicWebUrls.httpOrHttps(website).orElseThrow(() -> NexoraException.validation(
                "websiteUrl", "INVALID_URL", "Enter the full address, starting with https://."));
        if (!links.isEmpty() && links.get(0).url().equalsIgnoreCase(valid)) {
            return List.copyOf(links);
        }
        if (!links.isEmpty()) {
            links.remove(0);
        }
        links.removeIf(link -> link.url().equalsIgnoreCase(valid));
        links.add(0, new ProfileView.Link(valid, null));
        while (links.size() > MAX_LINKS) {
            links.remove(links.size() - 1);
        }
        return List.copyOf(links);
    }

    /** The first link's URL, which {@code profiles_profile.website_url} mirrors. */
    public static Optional<String> firstUrl(List<ProfileView.Link> links) {
        return links == null || links.isEmpty() ? Optional.empty() : Optional.of(links.get(0).url());
    }

    private static String label(String field, String label) {
        if (label.isEmpty()) {
            return null;
        }
        if (label.codePointCount(0, label.length()) > LABEL_MAX) {
            throw NexoraException.validation(field + ".label", "TOO_LONG",
                    "Keep the label to " + LABEL_MAX + " characters.");
        }
        // Control characters and bidi overrides (which can make a label read as a different address). Other format
        // characters are allowed: the zero-width joiner is part of many emoji.
        boolean control = label.codePoints().anyMatch(cp -> Character.isISOControl(cp)
                || cp == 0x200E || cp == 0x200F || (cp >= 0x202A && cp <= 0x202E) || (cp >= 0x2066 && cp <= 0x2069));
        if (control) {
            throw NexoraException.validation(field + ".label", "INVALID_CHARACTERS",
                    "Use letters, numbers and punctuation in the label.");
        }
        return label;
    }
}
