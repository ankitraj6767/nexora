package com.nexora.users.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.identity.api.ContentLanguagePreferences;
import com.nexora.identity.api.ContentLanguages;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

/** One transaction and one current account preference snapshot across the two identity ports. */
@Service
public class AccountPreferencesService {
    private final AccountDirectory accounts;
    private final ContentLanguagePreferences reading;

    public AccountPreferencesService(AccountDirectory accounts, ContentLanguagePreferences reading) {
        this.accounts = accounts;
        this.reading = reading;
    }

    public record Snapshot(AccountDirectory.Account account, ContentLanguagePreferences.Preferences content) { }

    @Transactional(readOnly = true)
    public Snapshot read(UUID userId) {
        return current(userId);
    }

    @Transactional
    public Snapshot update(UUID userId, String locale, String timezone,
                           List<String> contentLanguages, Boolean translateAutomatically) {
        // Validate the language list before either mutation, as the original controller did.
        List<String> languages = contentLanguages == null ? null : ContentLanguages.normalise(contentLanguages);

        // The two identity writers share the existing account row lock. Acquire it before reading a
        // mutable snapshot; both sparse changes then merge into the same transaction and managed row.
        if (locale != null || timezone != null) {
            accounts.updateLocalePreferences(userId, locale, timezone);
        }
        if (languages != null || translateAutomatically != null) {
            reading.update(userId, languages, translateAutomatically);
        }
        return current(userId);
    }

    private Snapshot current(UUID userId) {
        AccountDirectory.Account account = accounts.findById(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        return new Snapshot(account, reading.of(userId));
    }
}
