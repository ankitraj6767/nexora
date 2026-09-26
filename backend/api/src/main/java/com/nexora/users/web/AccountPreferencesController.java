package com.nexora.users.web;

import com.nexora.identity.api.AccountDirectory;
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

/**
 * Language and timezone: the account settings that decide how things are written and when "tomorrow" is.
 *
 * <h2>Why these were not editable before</h2>
 * They were set once at registration — and the web client hardcoded {@code en-IN} / {@code Asia/Kolkata} for
 * everybody, because there was no screen to collect them. So every web user outside India had event reminders,
 * quiet hours and dates computed in the wrong zone, with no way to fix it.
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

    public AccountPreferencesController(AccountDirectory accounts) {
        this.accounts = accounts;
    }

    @GetMapping
    @RequiresPermission(Permission.USERS_ACCOUNT_READ_OWN)
    public PreferencesView read() {
        return accounts.findById(CurrentPrincipal.require().userId())
                .map(PreferencesView::of)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
    }

    /** Partial: an absent field is left alone. */
    @PatchMapping
    @RequiresPermission(Permission.USERS_PROFILE_WRITE_OWN)
    public PreferencesView update(@Valid @RequestBody UpdateRequest request) {
        return PreferencesView.of(accounts.updateLocalePreferences(
                CurrentPrincipal.require().userId(), request.locale(), request.timezone()));
    }

    /**
     * @param locale   BCP-47, e.g. {@code hi-IN}
     * @param timezone IANA zone id, e.g. {@code Europe/Berlin}. Offsets are refused because they ignore DST
     */
    public record UpdateRequest(
            @Size(max = 35) String locale,
            @Size(max = 64) String timezone
    ) {
    }

    /**
     * @param countryCode ISO-3166 alpha-2, or null when the account never gave one
     * @param region      the privacy profile ({@code EU_UK}, {@code IN}, {@code US_STATE}, {@code ROW})
     */
    public record PreferencesView(String locale, String timezone, String countryCode, String region) {
        static PreferencesView of(AccountDirectory.Account account) {
            return new PreferencesView(account.locale(), account.timezone(), account.countryCode(),
                    account.region());
        }
    }
}
