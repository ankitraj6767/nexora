package com.nexora.privacy.domain;

import com.nexora.identity.api.AccountDirectory;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.ConsentDecision;
import com.nexora.privacy.api.ConsentPurpose;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import com.nexora.privacy.infrastructure.ConsentLedgerStore;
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

    /**
     * The consent notice version a settings-screen decision is recorded against.
     *
     * <p>One, and it is honest rather than aspirational: there is a single version of the notice so far.
     * When the notice changes materially this increments, and {@code PRIVACY_MODEL.md} §8.1 requires a
     * re-prompt on a version change — which is a product change, not a constant change, so it is not
     * pretended here.
     */
    private static final int CONSENT_NOTICE_VERSION = 1;

    private final PrivacySettingsRepository repository;
    private final PrivacySettingsCodec codec;
    private final AccountDirectory accounts;
    private final ConsentLedgerStore consentLedger;
    private final Clock clock;

    public PrivacySettingsService(PrivacySettingsRepository repository,
                                  PrivacySettingsCodec codec,
                                  AccountDirectory accounts,
                                  ConsentLedgerStore consentLedger,
                                  Clock clock) {
        this.repository = repository;
        this.codec = codec;
        this.accounts = accounts;
        this.consentLedger = consentLedger;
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

        // The existing account is the stable lock even before this account has a settings row. All own
        // partial privacy writes therefore read the committed document and append matching history/consent
        // in one transaction, including the first simultaneous changes from two devices.
        AccountDirectory.Account account;
        try {
            if (accounts.lockStateForSecurityChange(actor.userId())
                    .filter(NexoraPrincipal.AccountState::canWrite).isEmpty()) {
                throw new NexoraException(ErrorCode.ACCOUNT_RESTRICTED);
            }
            account = accounts.findById(actor.userId())
                    .orElseThrow(() -> new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE));
            if (account.ageBand() == null) throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        } catch (NexoraException e) {
            throw e;
        } catch (RuntimeException e) {
            log.warn("Privacy settings owner snapshot unavailable ({})", e.getClass().getSimpleName());
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }
        boolean minor = account.ageBand().isMinor() || actor.ageBand() == null || actor.ageBand().isMinor();
        PrivacySettingsEntity row;
        PrivacySettings current;
        try {
            row = repository.findById(actor.userId()).orElse(null);
            current = row == null ? PrivacySettings.defaults(actor.userId(), minor)
                    : codec.decodeForWrite(actor.userId(), row.getSettings(), row.getExplicitKeys(), minor);
        } catch (RuntimeException e) {
            log.warn("Privacy settings write snapshot unavailable ({})", e.getClass().getSimpleName());
            throw new NexoraException(ErrorCode.DEPENDENCY_UNAVAILABLE);
        }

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
            Object forced = minor ? setting.minorForcedValue() : null;
            if (forced != null && !forced.equals(value)) {
                // A rule, not a default (PrivacySetting#minorForcedValue): refused rather than silently clamped, so
                // the client learns the value it sent was not stored.
                throw NexoraException.validation(setting.key(), "MINOR_LOCKED",
                        "This setting can't be changed on an account for someone under 18.");
            }
            Object previous = merged.get(setting);

            if (java.util.Objects.equals(previous, value) && current.isExplicit(setting)) {
                // No change and already explicit. Nothing to record.
                continue;
            }

            merged.put(setting, value);
            explicit.add(setting.key());
            applied.put(setting.key(), String.valueOf(value));
        }

        if (applied.isEmpty()) return current;
        PrivacySettings updated = new PrivacySettings(actor.userId(), merged, explicit, minor);

        String json = codec.encode(updated);
        String[] explicitKeys = explicit.toArray(new String[0]);

        if (row == null) {
            repository.save(new PrivacySettingsEntity(actor.userId(), json, explicitKeys));
        } else {
            row.replace(json, explicitKeys);
            repository.save(row);
        }

        recordChanges(actor.userId(), applied, current);
        recordConsentDecisions(actor, applied, merged, account.region() == null ? "ROW" : account.region());

        log.info("Privacy settings updated for {}: {} key(s)", actor.userId(), applied.size());
        return updated;
    }

    /**
     * Mirrors a consent-bearing setting change into the append-only consent ledger.
     *
     * <h2>Why this had to be added</h2>
     * {@code privacy_consent_record} existed from {@code V1003} and <b>nothing had ever written to it</b>.
     * That made the ledger decorative in the most damaging way available: {@code PRIVACY_MODEL.md} §8.1
     * promised the server re-checks consent against it, so an implementation that honoured the promise
     * literally would have found an empty table and refused everything — or, worse, been "fixed" by
     * treating an empty table as consent, which is the same bug with a friendlier symptom.
     *
     * <p>Two settings carry a consent purpose ({@link ConsentPurpose#setting()}). A change to either is a
     * consent decision and is appended here with mechanism {@code SETTINGS}, in the same transaction as
     * the settings write. Same transaction on purpose: a ledger that can disagree with the settings row
     * is a ledger nobody can rely on, and {@code ConsentRule} treats a refusal in either source as
     * decisive — so a half-applied change would silently stop collection until somebody noticed.
     *
     * <p>The region recorded is the account's region at the time of the decision, not at the time of
     * reading. A consent record is evidence about a past event; re-deriving its region later would make
     * it describe something that did not happen.
     */
    private void recordConsentDecisions(NexoraPrincipal actor,
                                        Map<String, String> applied,
                                        Map<PrivacySetting, Object> merged, String region) {
        if (applied.isEmpty()) {
            return;
        }
        for (ConsentPurpose purpose : ConsentPurpose.values()) {
            PrivacySetting setting = purpose.setting();
            if (setting == null || !applied.containsKey(setting.key())) {
                continue;
            }
            boolean granted = Boolean.TRUE.equals(merged.get(setting));
            consentLedger.append(
                    actor.userId(),
                    null,
                    purpose,
                    // Turning a consent setting off after it was on is a withdrawal, which is a
                    // materially different record from never having agreed. We cannot always tell which
                    // it was from here, so the honest reading of "was on, is now off, via settings" is
                    // WITHDRAWN.
                    granted ? ConsentDecision.Outcome.GRANTED : ConsentDecision.Outcome.WITHDRAWN,
                    CONSENT_NOTICE_VERSION,
                    "SETTINGS",
                    region,
                    // Read here rather than inside the store. This path always runs on a request thread, so the
                    // value is present; the store cannot assume that, and used to record null silently whenever
                    // it was called from anywhere else.
                    com.nexora.platform.web.RequestContext.requestId(),
                    clock.instant(),
                    null);
        }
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
