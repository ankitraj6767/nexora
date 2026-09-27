package com.nexora.auth.domain;

import com.nexora.platform.error.NexoraException;

import java.util.Locale;

/** The identity providers, matching {@code auth_oauth_identity_provider_valid}. */
public enum OAuthProvider {
    GOOGLE("Google"),
    APPLE("Apple");

    private final String displayName;

    OAuthProvider(String displayName) {
        this.displayName = displayName;
    }

    public String displayName() {
        return displayName;
    }

    /** The lower-case path segment, e.g. {@code google}. */
    public String slug() {
        return name().toLowerCase(Locale.ROOT);
    }

    public static OAuthProvider fromPath(String value) {
        for (OAuthProvider provider : values()) {
            if (provider.slug().equalsIgnoreCase(value == null ? "" : value.strip())) {
                return provider;
            }
        }
        throw NexoraException.notFound(com.nexora.platform.error.ErrorCode.NOT_FOUND);
    }
}
