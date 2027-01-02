package com.nexora.identity.domain;

import com.nexora.identity.api.BirthDates;
import com.nexora.identity.api.ContentLanguagePreferences;
import com.nexora.identity.api.ContentLanguages;
import com.nexora.identity.infrastructure.UserRepository;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * The two narrow {@code identity_user} ports added with V1073/V1074: reading-language preferences and the birth-date
 * read behind a profile's birthday.
 *
 * <p>Kept out of {@link AccountDirectoryService} so neither widens {@code AccountDirectory}, which every module
 * hydrates. The write here touches only the two V1073 columns and never the principal: neither is on it.
 */
@Service
public class AccountPreferenceService implements ContentLanguagePreferences, BirthDates {

    private final UserRepository users;
    private final Clock clock;

    public AccountPreferenceService(UserRepository users, Clock clock) {
        this.users = users;
        this.clock = clock;
    }

    @Override
    @Transactional(readOnly = true)
    public Preferences of(UUID userId) {
        return users.findById(userId).map(AccountPreferenceService::toPreferences).orElse(Preferences.NONE);
    }

    @Override
    @Transactional
    public Preferences update(UUID userId, List<String> contentLanguages, Boolean translateAutomatically) {
        // Validated before the row is read, so a refused list costs no query.
        List<String> normalised = contentLanguages == null ? null : ContentLanguages.normalise(contentLanguages);
        if (normalised == null && translateAutomatically == null) {
            return users.findById(userId).map(AccountPreferenceService::toPreferences)
                    .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        }
        // Both ordinary preference writers share this existing account-row lock. A sparse patch must
        // merge against the committed values, not overwrite another device's unrelated choice.
        UserEntity user = users.findByIdForUpdate(userId)
                .orElseThrow(() -> NexoraException.notFound(ErrorCode.USER_NOT_FOUND));
        user.changeContentLanguagePreferences(normalised, translateAutomatically, clock.instant());
        users.save(user);
        return toPreferences(user);
    }

    @Override
    @Transactional(readOnly = true)
    public Optional<LocalDate> birthDateOf(UUID userId) {
        return users.findById(userId).map(UserEntity::getBirthDate);
    }

    private static Preferences toPreferences(UserEntity user) {
        return new Preferences(user.getContentLanguages(), user.isTranslateAutomatically());
    }
}
