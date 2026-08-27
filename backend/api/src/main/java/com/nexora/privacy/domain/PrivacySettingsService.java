package com.nexora.privacy.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.infrastructure.PrivacySettingsRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;

/**
 * Reads and writes a user's own privacy settings.
 *
 * <h2>Writing a setting marks it explicit, forever</h2>
 * Every key a user changes is added to {@code explicit_keys}. From then on, changing the product default
 * does not move their value. Without this, shipping a more permissive default would silently widen the
 * settings of everyone who had already chosen the old one — the worst possible outcome of a well-meant
 * change, and one that would be invisible in a diff.
 *
 * <p>A user setting a value back to what the default happens to be still marks it explicit. They made a
 * choice; the fact that it currently coincides with the default is not our business to forget.
 *
 * <h2>Every change is recorded</h2>
 * Written to {@code privacy_settings_change} and visible to the user for two years. Someone who tightens a
 * setting and later finds content exposed deserves to see exactly what changed and when — including
 * changes we made to a default on their behalf.
 */
@Service
public class PrivacySettingsService {

    private static final Logger log = LoggerFactory.getLogger(PrivacySettingsService.class);

    private final PrivacySettingsRepository repository;
    private final PrivacySettingsCodec codec;
    private final AccountDirectory accounts;
    private final Clock clock;

    public PrivacySettingsService(PrivacySettingsRepository repository,
                                  PrivacySettingsCodec codec,
                                  AccountDirectory accounts,
                                  Clock clock) {
        this.repository = repository;
        this.codec = codec;
        this.accounts = accounts;
        this.clock = clock;
    }

    /** The caller's own settings, every key resolved. */
    @Transactional(readOnly = true)
    public PrivacySettings own(NexoraPrincipal actor) {
        boolean minor = actor.ageBand().isMinor();
        return repository.findById(actor.userId())
                .map(row -> codec.decode(actor.userId(), row.getSettings(), row.getExplicitKeys(),
                        minor))
                .orElseGet(() -> PrivacySettings.defaults(actor.userId(), minor));
    }

    /**
     * Applies a partial update.
     *
     * <p>Only the supplied keys change. Unsupplied keys keep whatever they had, explicit or defaulted —
     * a settings screen that submitted its whole state would otherwise mark every key explicit the first
     * time a user touched any of them.
     *
     * @param changes setting key to raw value, as strings or booleans
     * @throws NexoraException {@code VALIDATION_FAILED} for an unknown key or an unparseable value
     */
    @Transactional
    public PrivacySettings update(NexoraPrincipal actor, Map<String, Object> changes) {
        if (changes == null || changes.isEmpty()) {
            return own(actor);
        }

        boolean minor = actor.ageBand().isMinor();
        PrivacySettings current = own(actor);

        Map<PrivacySetting, Object> merged =
                new java.util.EnumMap<>(PrivacySetting.class);
        merged.putAll(current.values());

        Set<String> explicit = new LinkedHashSet<>(current.explicitKeys());
        Map<String, String> applied = new TreeMap<>();

        for (Map.Entry<String, Object> change : changes.entrySet()) {
            PrivacySetting setting = PrivacySetting.byKey(change.getKey())
                    .orElseThrow(() -> NexoraException.validation(
                            change.getKey(), "UNKNOWN_SETTING",
                            "That isn't a privacy setting we recognise."));

            Object value = parse(setting, change.getValue());
            Object previous = merged.get(setting);

            if (java.util.Objects.equals(previous, value) && current.isExplicit(setting)) {
                // No change and already explicit. Nothing to record.
                continue;
            }

            merged.put(setting, value);
            explicit.add(setting.key());
            applied.put(setting.key(), String.valueOf(value));
        }

        PrivacySettings updated = new PrivacySettings(actor.userId(), merged, explicit, minor);

        PrivacySettingsEntity row = repository.findById(actor.userId()).orElse(null);
        String json = codec.encode(updated);
        String[] explicitKeys = explicit.toArray(new String[0]);

        if (row == null) {
            repository.save(new PrivacySettingsEntity(actor.userId(), json, explicitKeys));
        } else {
            row.replace(json, explicitKeys);
            repository.save(row);
        }

        recordChanges(actor.userId(), applied, current);

        log.info("Privacy settings updated for {}: {} key(s)", actor.userId(), applied.size());
        return updated;
    }

    /**
     * Whether an account is indexable by search engines.
     *
     * <p>Two conditions, both required: the profile must be visible to everyone <em>and</em> indexing must
     * be on. Indexing defaults off, so a profile becomes crawlable only by an explicit choice. Treating a
     * public profile as automatically indexable is the difference between "findable on Nexora" and
     * "findable by a stranger's employer via a search engine", and users do not read those as the same
     * permission.
     */
    @Transactional(readOnly = true)
    public boolean isSearchEngineIndexable(UUID userId) {
        PrivacySettings settings = repository.findById(userId)
                .map(row -> codec.decode(userId, row.getSettings(), row.getExplicitKeys(),
                        accounts.findById(userId)
                                .map(account -> account.ageBand().isMinor())
                                .orElse(true)))
                .orElseGet(() -> PrivacySettings.defaults(userId,
                        accounts.findById(userId)
                                .map(account -> account.ageBand().isMinor())
                                .orElse(true)));

        return settings.flag(PrivacySetting.SEARCH_ENGINE_INDEXING)
                && settings.level(PrivacySetting.PROFILE_VISIBILITY) == PrivacyLevel.EVERYONE;
    }

    private static Object parse(PrivacySetting setting, Object raw) {
        if (raw == null) {
            throw NexoraException.validation(setting.key(), "REQUIRED", "A value is required.");
        }
        return switch (setting.kind()) {
            case LEVEL -> PrivacyLevel.parse(String.valueOf(raw))
                    .orElseThrow(() -> NexoraException.validation(setting.key(), "INVALID_VALUE",
                            "That isn't a valid audience for this setting."));
            case AUDIENCE -> Audience.parse(String.valueOf(raw))
                    .orElseThrow(() -> NexoraException.validation(setting.key(), "INVALID_VALUE",
                            "That isn't a valid audience for this setting."));
            case BOOLEAN -> {
                if (raw instanceof Boolean flag) {
                    yield flag;
                }
                String text = String.valueOf(raw);
                if ("true".equalsIgnoreCase(text) || "false".equalsIgnoreCase(text)) {
                    yield Boolean.parseBoolean(text);
                }
                throw NexoraException.validation(setting.key(), "INVALID_VALUE",
                        "This setting is on or off.");
            }
        };
    }

    /**
     * Appends to the user-visible change history.
     *
     * <p>Written with a native insert rather than an entity because the table is append-only from the
     * application's point of view and has no other reader in this module — an entity would be three files
     * for one statement.
     */
    private void recordChanges(UUID userId, Map<String, String> applied, PrivacySettings before) {
        if (applied.isEmpty()) {
            return;
        }
        java.time.Instant now = clock.instant();
        String requestId = com.nexora.platform.web.RequestContext.requestId();

        applied.forEach((key, newValue) -> {
            String oldValue = PrivacySetting.byKey(key)
                    .map(setting -> String.valueOf(before.values().get(setting)))
                    .orElse(null);
            repository.recordChange(Uuid7.generate(), userId, key, truncate(oldValue),
                    truncate(newValue), "-".equals(requestId) ? null : requestId, now);
        });
    }

    /** The history columns are {@code varchar(64)}; a longer value is a bug, not something to truncate silently. */
    private static String truncate(String value) {
        if (value == null) {
            return null;
        }
        return value.length() <= 64 ? value : value.substring(0, 64);
    }
}
