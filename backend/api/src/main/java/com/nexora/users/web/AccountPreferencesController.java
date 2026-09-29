package com.nexora.users.web;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.ContentLanguagePreferences;
import com.nexora.identity.api.ContentLanguages;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.RequiresPermission;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/**
 * Language and timezone: the account settings that decide how things are written and when "tomorrow" is.
 *
 * <h2>Why these were not editable before</h2>
 * They were set once at registration — and the web client hardcoded {@code en-IN} / {@code Asia/Kolkata} for
 * everybody, because there was no screen to collect them. So every web user outside India had event reminders,
 * quiet hours and dates computed in the wrong zone, with no way to fix it.
 *
 * <h2>Reading languages (V1073)</h2>
 * {@code contentLanguages} — the languages somebody reads posts in, most preferred first — and
 * {@code translateAutomatically}. Separate from {@code locale}, which is the language the product's own words are
 * in: a reader may want the app in English and posts in Hindi and Tamil. Discover prefers posts in these languages
 * ({@code DiscoverRanker}); nothing is ever hidden for being in another language. {@code translateAutomatically} is
 * stored for clients only — the server does not translate posts.
 *
 * <h2>What is deliberately not here</h2>
 * Country and privacy region are shown, never changed. The region selects the account's privacy defaults (GDPR
 * opt-in versus opt-out analytics, and more), and a self-service switch would be an opt-out from the strictest
 * profile for anybody who wanted one. Moving country is a support flow with evidence, not a dropdown.
 */
@RestController
@RequestMapping("/api/v1/users/me/preferences")
public class AccountPreferencesController {

    private final AccountDirectory accounts;
    private final ContentLanguagePreferences reading;

    public AccountPreferencesController(AccountDirectory accounts, ContentLanguagePreferences reading) {
        this.accounts = accounts;
        this.reading = reading;
    }

    @GetMapping
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public PreferencesView read() {
        UUID userId = CurrentPrincipal.require().userId();
        AccountDirectory.Account account = accounts.findById(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        return PreferencesView.of(account, reading.of(userId));
    }

    /** Partial: an absent field is left alone. */
    @PatchMapping
    @RequiresPermission(Permission.USERS_PROFILE_WRITE_OWN)
    public PreferencesView update(@Valid @RequestBody UpdateRequest request) {
        UUID userId = CurrentPrincipal.require().userId();
        // The language list is checked before anything is written, so a refused list never leaves a half-applied
        // PATCH behind with the locale changed and the languages not.
        List<String> languages = request.contentLanguages() == null
                ? null
                : ContentLanguages.normalise(request.contentLanguages());

        AccountDirectory.Account account = request.locale() == null && request.timezone() == null
                ? accounts.findById(userId).orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND))
                : accounts.updateLocalePreferences(userId, request.locale(), request.timezone());
        ContentLanguagePreferences.Preferences content = languages == null && request.translateAutomatically() == null
                ? reading.of(userId)
                : reading.update(userId, languages, request.translateAutomatically());
        return PreferencesView.of(account, content);
    }

    /**
     * @param locale                 BCP-47, e.g. {@code hi-IN}
     * @param timezone               IANA zone id, e.g. {@code Europe/Berlin}. Offsets are refused because they ignore
     *                               DST
     * @param contentLanguages       ISO-639-1 codes, most preferred first, at most {@value ContentLanguages#MAX}. A
     *                               full tag is reduced to its primary subtag ({@code hi-IN} → {@code hi}) and a
     *                               repeat is dropped. Empty clears; absent leaves alone. The size bound here is only
     *                               a backstop — the domain answers {@code TOO_MANY} with the real limit
     * @param translateAutomatically absent leaves alone
     */
    public record UpdateRequest(
            @Size(max = 35) String locale,
            @Size(max = 64) String timezone,
            @Size(max = 50) List<@Size(max = 35) String> contentLanguages,
            Boolean translateAutomatically
    ) {
    }

    /**
     * @param countryCode            ISO-3166 alpha-2, or null when the account never gave one
     * @param region                 the privacy profile ({@code EU_UK}, {@code IN}, {@code US_STATE}, {@code ROW})
     * @param contentLanguages       most preferred first; empty when not set
     * @param translateAutomatically the stored choice; see the class comment
     */
    public record PreferencesView(String locale, String timezone, String countryCode, String region,
                                  List<String> contentLanguages, boolean translateAutomatically) {
        static PreferencesView of(AccountDirectory.Account account, ContentLanguagePreferences.Preferences content) {
            return new PreferencesView(account.locale(), account.timezone(), account.countryCode(),
                    account.region(), content.contentLanguages(), content.translateAutomatically());
        }
    }
}
