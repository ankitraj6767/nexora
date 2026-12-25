package com.nexora.privacy.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.nexora.privacy.api.Audience;
import com.nexora.privacy.api.PrivacyLevel;
import com.nexora.privacy.api.PrivacySetting;
import com.nexora.privacy.api.PrivacySettings;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.EnumMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Converts between the stored JSONB document and resolved {@link PrivacySettings}.
 *
 * <h2>An unreadable value resolves to the default, never to permissive</h2>
 * A key holding {@code "EVERYBODY"} instead of {@code "EVERYONE"} — a typo, a hand-edited row, a
 * half-finished migration — resolves to the setting's default and logs a warning. It does <b>not</b>
 * resolve to null and it does not throw. Throwing would take a profile page down over one bad key;
 * returning null would let a caller treat it as absent, and absent tends to be read as unrestricted.
 *
 * <p>The document is nested to match the setting keys ({@code privacy.profile.visibility} becomes
 * {@code {"privacy":{"profile":{"visibility":…}}}}) because the generated columns in the table use
 * {@code #>>} paths, and a flat document would need them rewritten.
 */
@Component
public class PrivacySettingsCodec {

    private static final Logger log = LoggerFactory.getLogger(PrivacySettingsCodec.class);

    private final ObjectMapper objectMapper;

    public PrivacySettingsCodec(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    /**
     * Resolves a stored document into every catalogue key.
     *
     * @param minor whether to apply minor defaults for keys the user has not set
     */
    public PrivacySettings decode(UUID userId, String json, String[] explicitKeys, boolean minor) {
        Map<PrivacySetting, Object> resolved = new EnumMap<>(PrivacySetting.class);
        JsonNode root = parse(userId, json);

        for (PrivacySetting setting : PrivacySetting.values()) {
            Object fallback = setting.defaultFor(minor);
            JsonNode node = root == null ? null : at(root, setting.key());

            if (node == null || node.isNull() || node.isMissingNode()) {
                resolved.put(setting, fallback);
                continue;
            }
            resolved.put(setting, coerce(setting, node, fallback));
        }

        return new PrivacySettings(userId, resolved,
                explicitKeys == null ? Set.of() : Set.of(explicitKeys), minor);
    }

    /**
     * Strict current document for a partial write. A read may tolerate a malformed value for availability;
     * a write must not replace an unreadable or newer-build choice with a default and erase that choice.
     */
    public PrivacySettings decodeForWrite(UUID userId, String json, String[] explicitKeys, boolean minor) {
        try {
            JsonNode root = objectMapper.readTree(json);
            if (root == null || !root.isObject()) throw new IllegalStateException("Invalid settings document");
            Map<PrivacySetting, Object> stored = new EnumMap<>(PrivacySetting.class);
            collectStored(root, "", stored);
            Set<String> explicit = new java.util.LinkedHashSet<>();
            if (explicitKeys == null) throw new IllegalStateException("Missing explicit keys");
            for (String key : explicitKeys) {
                PrivacySetting setting = PrivacySetting.byKey(key).orElseThrow(() ->
                        new IllegalStateException("Unknown explicit setting"));
                if (!explicit.add(key) || !stored.containsKey(setting)) {
                    throw new IllegalStateException("Unresolved explicit setting");
                }
            }
            Map<PrivacySetting, Object> resolved = new EnumMap<>(PrivacySetting.class);
            resolved.putAll(PrivacySettings.defaults(userId, minor).values());
            resolved.putAll(stored);
            if (minor) {
                for (PrivacySetting setting : PrivacySetting.values()) {
                    Object forced = setting.minorForcedValue();
                    if (forced != null) resolved.put(setting, forced);
                }
            }
            return new PrivacySettings(userId, resolved, explicit, minor);
        } catch (com.fasterxml.jackson.core.JsonProcessingException | RuntimeException e) {
            throw new IllegalStateException("Privacy settings write snapshot is unavailable", e);
        }
    }

    private void collectStored(JsonNode node, String path, Map<PrivacySetting, Object> stored) {
        if (node.isObject()) {
            if (!path.isEmpty() && java.util.Arrays.stream(PrivacySetting.values())
                    .noneMatch(setting -> setting.key().startsWith(path + "."))) {
                throw new IllegalStateException("Unknown settings object");
            }
            node.properties().forEach(field -> {
                if (field.getKey().isBlank() || field.getKey().contains(".")) {
                    throw new IllegalStateException("Invalid stored settings path");
                }
                collectStored(field.getValue(), path.isEmpty() ? field.getKey() : path + "." + field.getKey(), stored);
            });
            return;
        }
        PrivacySetting setting = PrivacySetting.byKey(path).orElseThrow(() ->
                new IllegalStateException("Unknown stored setting"));
        Object value = switch (setting.kind()) {
            case LEVEL -> {
                if (!node.isTextual()) throw new IllegalStateException("Invalid stored level");
                yield PrivacyLevel.parse(node.textValue()).orElseThrow(() -> new IllegalStateException("Invalid stored level"));
            }
            case AUDIENCE -> {
                if (!node.isTextual()) throw new IllegalStateException("Invalid stored audience");
                yield Audience.parse(node.textValue()).orElseThrow(() -> new IllegalStateException("Invalid stored audience"));
            }
            case BOOLEAN -> {
                if (!node.isBoolean()) throw new IllegalStateException("Invalid stored flag");
                yield node.booleanValue();
            }
        };
        if (stored.put(setting, value) != null) throw new IllegalStateException("Duplicate stored setting");
    }

    /** Serialises a resolved set back to the nested document shape the table expects. */
    public String encode(PrivacySettings settings) {
        ObjectNode root = objectMapper.createObjectNode();
        for (PrivacySetting setting : PrivacySetting.values()) {
            Object value = settings.values().get(setting);
            if (value == null) {
                continue;
            }
            put(root, setting.key(), value);
        }
        try {
            return objectMapper.writeValueAsString(root);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            // Cannot happen for an ObjectNode we built, and a silent empty document would be a
            // catastrophic default, so this is deliberately fatal.
            throw new IllegalStateException("Could not serialise privacy settings", e);
        }
    }

    private JsonNode parse(UUID userId, String json) {
        if (json == null || json.isBlank()) {
            return null;
        }
        try {
            return objectMapper.readTree(json);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            // An unparseable document means every key falls back to its default. Logged at warn because
            // it indicates a corrupt row, not a user action.
            log.warn("Privacy settings for {} are not valid JSON; using defaults for every key", userId);
            return null;
        }
    }

    private Object coerce(PrivacySetting setting, JsonNode node, Object fallback) {
        return switch (setting.kind()) {
            case LEVEL -> PrivacyLevel.parse(node.asText())
                    .orElseGet(() -> {
                        log.warn("Unrecognised privacy level '{}' for {}; using the default",
                                node.asText(), setting.key());
                        return (PrivacyLevel) fallback;
                    });
            case AUDIENCE -> Audience.parse(node.asText())
                    .orElseGet(() -> {
                        log.warn("Unrecognised audience '{}' for {}; using the default",
                                node.asText(), setting.key());
                        return (Audience) fallback;
                    });
            case BOOLEAN -> {
                if (node.isBoolean()) {
                    yield node.booleanValue();
                }
                log.warn("Non-boolean value for {}; using the default", setting.key());
                yield fallback;
            }
        };
    }

    /** Walks a dotted key into the nested document. */
    private static JsonNode at(JsonNode root, String dottedKey) {
        JsonNode current = root;
        for (String segment : dottedKey.split("\\.")) {
            if (current == null || !current.isObject()) {
                return null;
            }
            current = current.get(segment);
        }
        return current;
    }

    /** Creates the intermediate objects for a dotted key and sets the leaf. */
    private static void put(ObjectNode root, String dottedKey, Object value) {
        String[] segments = dottedKey.split("\\.");
        ObjectNode current = root;
        for (int i = 0; i < segments.length - 1; i++) {
            JsonNode existing = current.get(segments[i]);
            if (existing instanceof ObjectNode object) {
                current = object;
            } else {
                current = current.putObject(segments[i]);
            }
        }
        String leaf = segments[segments.length - 1];
        if (value instanceof Boolean flag) {
            current.put(leaf, flag);
        } else {
            current.put(leaf, String.valueOf(value));
        }
    }
}
