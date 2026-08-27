package com.nexora.privacy.api;

import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * One account's resolved privacy settings.
 *
 * <p>Resolved means every key in the catalogue has a value: either the user's explicit choice or the live
 * default for their age band. A caller never has to handle "absent", which removes the single most likely
 * privacy bug — reading a missing key, getting null, and treating null as permissive.
 *
 * @param userId       whose settings these are
 * @param values       every catalogue key, resolved
 * @param explicitKeys the keys the user actually chose. Present keys survive a default change
 * @param minor        whether minor defaults were applied
 */
public record PrivacySettings(
        UUID userId,
        Map<PrivacySetting, Object> values,
        Set<String> explicitKeys,
        boolean minor
) {

    public PrivacySettings {
        values = Map.copyOf(values);
        explicitKeys = Set.copyOf(explicitKeys);
    }

    public PrivacyLevel level(PrivacySetting setting) {
        Object value = values.get(setting);
        if (value instanceof PrivacyLevel level) {
            return level;
        }
        // A type mismatch means a corrupt row or a catalogue change without a migration. Falling back to
        // the default is the protective choice and is logged by the loader.
        return (PrivacyLevel) setting.defaultFor(minor);
    }

    public Audience audience(PrivacySetting setting) {
        Object value = values.get(setting);
        if (value instanceof Audience audience) {
            return audience;
        }
        return (Audience) setting.defaultFor(minor);
    }

    public boolean flag(PrivacySetting setting) {
        Object value = values.get(setting);
        if (value instanceof Boolean flag) {
            return flag;
        }
        return (Boolean) setting.defaultFor(minor);
    }

    /** Whether the user explicitly chose this setting, as opposed to inheriting the default. */
    public boolean isExplicit(PrivacySetting setting) {
        return explicitKeys.contains(setting.key());
    }

    /**
     * The settings of an account we could not load.
     *
     * <p>Every level becomes {@link PrivacyLevel#NO_ONE} and every discovery flag false. This is the
     * fail-closed default: if the privacy store is unavailable we show nothing rather than everything.
     * A read outage is a degraded product; a read outage that exposes private profiles is an incident.
     */
    public static PrivacySettings failClosed(UUID userId) {
        java.util.Map<PrivacySetting, Object> closed =
                new java.util.EnumMap<>(PrivacySetting.class);
        for (PrivacySetting setting : PrivacySetting.values()) {
            closed.put(setting, switch (setting.kind()) {
                case LEVEL -> PrivacyLevel.NO_ONE;
                case AUDIENCE -> Audience.PRIVATE;
                case BOOLEAN -> Boolean.FALSE;
            });
        }
        return new PrivacySettings(userId, closed, Set.of(), true);
    }

    /** The defaults for a brand-new account. */
    public static PrivacySettings defaults(UUID userId, boolean minor) {
        java.util.Map<PrivacySetting, Object> resolved =
                new java.util.EnumMap<>(PrivacySetting.class);
        for (PrivacySetting setting : PrivacySetting.values()) {
            resolved.put(setting, setting.defaultFor(minor));
        }
        return new PrivacySettings(userId, resolved, Set.of(), minor);
    }
}
