package com.nexora.platform.i18n;

import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.NexoraPrincipal;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.lang.NonNull;
import org.springframework.lang.Nullable;
import org.springframework.web.servlet.LocaleResolver;

import java.util.Enumeration;
import java.util.Locale;
import java.util.Optional;

/**
 * Decides which language a response is written in.
 *
 * <h2>Order, and why the account wins</h2>
 * <ol>
 *   <li>the authenticated account's stored locale;</li>
 *   <li>{@code Accept-Language}, restricted to {@link SupportedLocale};</li>
 *   <li>{@link SupportedLocale#DEFAULT}.</li>
 * </ol>
 *
 * <p>The account preference is first because a language choice is a property of the person, not of the
 * device in their hand. Somebody who set Hindi and then signs in on a friend's phone, a library
 * computer, or a browser installed by an OEM in a language they do not read should still get Hindi. The
 * header is a good guess for a caller we know nothing about, and a poor one for a caller who has
 * already told us.
 *
 * <h2>Why this class replaced AcceptHeaderLocaleResolver</h2>
 * The bean it replaced was an {@code AcceptHeaderLocaleResolver} whose javadoc described exactly the
 * ordering above. It could not do that — an accept-header resolver has no access to a principal and
 * reads only the header — so the account preference had never been honoured, while the comment said it
 * was. That is the failure mode where a control is convincing enough on the page that nobody tests it.
 *
 * <h2>Anonymous callers</h2>
 * {@link CurrentPrincipal#get()} returns the anonymous principal rather than null, and anonymous has no
 * locale, so step 1 is skipped without a null check. This resolver runs after the authentication
 * filter for authenticated routes; on an anonymous route the principal is simply empty and the header
 * decides, which is the correct answer for a caller with no stored preference.
 */
public class LocaleNegotiator implements LocaleResolver {

    /**
     * Cap on how many {@code Accept-Language} entries are considered.
     *
     * <p>The header is attacker-controlled and unbounded in length. Spring's own parser builds a sorted
     * list of every entry before anything looks at it, so a header with fifty thousand comma-separated
     * ranges is CPU spent on a request that will resolve to one of four locales. Browsers send at most a
     * handful.
     */
    private static final int MAX_ACCEPT_LANGUAGE_ENTRIES = 20;

    @Override
    @NonNull
    public Locale resolveLocale(@NonNull HttpServletRequest request) {
        Optional<SupportedLocale> fromAccount = fromPrincipal();
        if (fromAccount.isPresent()) {
            return fromAccount.get().locale();
        }
        return fromAcceptLanguage(request)
                .orElse(SupportedLocale.DEFAULT)
                .locale();
    }

    /**
     * Locale changes go through the account settings API, not through a response header.
     *
     * <p>A writable {@code LocaleResolver} would let any request change the language for the session,
     * which is a cookie write on a GET and a second, undocumented way to mutate a user preference.
     */
    @Override
    public void setLocale(@NonNull HttpServletRequest request,
                          @Nullable HttpServletResponse response,
                          @Nullable Locale locale) {
        throw new UnsupportedOperationException(
                "Locale is resolved from the account and Accept-Language. "
                        + "Change it through the account settings endpoint.");
    }

    private static Optional<SupportedLocale> fromPrincipal() {
        NexoraPrincipal principal = CurrentPrincipal.get();
        if (principal == null || principal.isAnonymous()) {
            return Optional.empty();
        }
        return SupportedLocale.parse(principal.locale());
    }

    /**
     * Reads the header by hand rather than via {@code request.getLocales()}.
     *
     * <p>Two reasons. The container's implementation returns the JVM default when the header is absent,
     * which would silently reintroduce the machine-dependent behaviour {@link SupportedLocale#DEFAULT}
     * exists to avoid. And it offers no way to bound the work, which
     * {@link #MAX_ACCEPT_LANGUAGE_ENTRIES} needs.
     *
     * <p>Quality values are honoured in order of appearance rather than sorted by {@code q}. Browsers
     * emit descending {@code q} already, and sorting attacker-supplied floats is work this does not need
     * to do to pick between four options — but an explicit {@code q=0} is respected, because that is the
     * one case where a client is saying "not this one" rather than expressing a preference.
     */
    private static Optional<SupportedLocale> fromAcceptLanguage(HttpServletRequest request) {
        Enumeration<String> headers = request.getHeaders("Accept-Language");
        if (headers == null) {
            return Optional.empty();
        }
        int considered = 0;
        while (headers.hasMoreElements()) {
            String header = headers.nextElement();
            if (header == null || header.isBlank()) {
                continue;
            }
            for (String entry : header.split(",")) {
                if (++considered > MAX_ACCEPT_LANGUAGE_ENTRIES) {
                    return Optional.empty();
                }
                Optional<SupportedLocale> candidate = parseEntry(entry);
                if (candidate.isPresent()) {
                    return candidate;
                }
            }
        }
        return Optional.empty();
    }

    /** Parses one {@code tag;q=value} entry, skipping wildcards and explicit refusals. */
    private static Optional<SupportedLocale> parseEntry(String entry) {
        String trimmed = entry.trim();
        if (trimmed.isEmpty()) {
            return Optional.empty();
        }
        int semicolon = trimmed.indexOf(';');
        String tag = (semicolon < 0 ? trimmed : trimmed.substring(0, semicolon)).trim();

        // "*" means "anything", which is not a preference and must not beat the default.
        if (tag.isEmpty() || "*".equals(tag)) {
            return Optional.empty();
        }
        if (semicolon >= 0 && isRefused(trimmed.substring(semicolon + 1))) {
            return Optional.empty();
        }
        return SupportedLocale.parse(tag);
    }

    /** True for {@code q=0}, which per RFC 9110 means "not acceptable". */
    private static boolean isRefused(String parameters) {
        for (String parameter : parameters.split(";")) {
            String candidate = parameter.trim();
            if (candidate.regionMatches(true, 0, "q=", 0, 2)) {
                try {
                    return Double.parseDouble(candidate.substring(2).trim()) == 0.0d;
                } catch (NumberFormatException e) {
                    // A malformed q is ignored rather than treated as a refusal: a client that cannot
                    // format a float still deserves copy in a language it asked for.
                    return false;
                }
            }
        }
        return false;
    }
}
