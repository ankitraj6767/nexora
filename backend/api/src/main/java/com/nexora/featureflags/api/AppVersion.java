package com.nexora.featureflags.api;

import java.util.Optional;

/**
 * A client app version, comparable numerically.
 *
 * <h2>Why this exists instead of comparing the strings</h2>
 * Because {@code "1.10.0" < "1.9.0"} is true for strings and false for versions. That is the entire
 * reason, and it is not a hypothetical: a feature gated on {@code APP_VERSION GTE 1.9.0} with a string
 * comparison switches itself back off for every client that upgrades to 1.10 — a rollout that appears to
 * work for weeks and then silently reverses on the release that was supposed to complete it.
 *
 * <p>The same bug also governs the forced-update floor in {@code featureflags_min_version}, where the
 * consequence is worse: a string comparison there would stop forcing an update on precisely the newer
 * clients, or force one on clients that are already current.
 *
 * <h2>What it accepts</h2>
 * One to four dot-separated non-negative integers, matching {@code SAFE_APP_VERSION} in
 * {@code NexoraRequestContextFilter} — so anything that reached the server through
 * {@code X-Nexora-App-Version} parses here. Missing components are zero, so {@code 1.4} equals
 * {@code 1.4.0}: a client sending a two-component version and a rule written with three must compare
 * equal rather than silently never matching.
 *
 * <p>No pre-release or build metadata. Semantic versioning's {@code 1.0.0-beta.1} ordering rules are
 * subtle, nothing in this product ships such a version, and supporting them would add a comparison
 * nobody can predict during an incident. An unparseable version returns empty and
 * {@code FlagEvaluator} treats it as "no value", which fails the rule closed.
 */
public record AppVersion(int major, int minor, int patch, int build) implements Comparable<AppVersion> {

    private static final int MAX_COMPONENTS = 4;

    /** A component ceiling, so a 40-digit number cannot be sent to overflow the parse. */
    private static final int MAX_COMPONENT_DIGITS = 6;

    public AppVersion {
        if (major < 0 || minor < 0 || patch < 0 || build < 0) {
            throw new IllegalArgumentException("Version components must be non-negative");
        }
    }

    /**
     * Parses a version, returning empty rather than throwing.
     *
     * <p>Empty for anything malformed, because this parses a client-supplied header and a value read from
     * a flag row written by an operator. Neither is worth a 500, and the caller's "no value" handling is
     * already the correct fail-closed behaviour.
     */
    public static Optional<AppVersion> parse(String value) {
        if (value == null || value.isBlank()) {
            return Optional.empty();
        }
        String trimmed = value.trim();
        // Split with a limit so a trailing dot produces an empty component and is refused below, rather
        // than being silently dropped — "1.4." should not parse as 1.4.0.
        String[] parts = trimmed.split("\\.", -1);
        if (parts.length == 0 || parts.length > MAX_COMPONENTS) {
            return Optional.empty();
        }

        int[] components = new int[MAX_COMPONENTS];
        for (int i = 0; i < parts.length; i++) {
            String part = parts[i];
            if (part.isEmpty() || part.length() > MAX_COMPONENT_DIGITS) {
                return Optional.empty();
            }
            for (int c = 0; c < part.length(); c++) {
                // Explicit digit check rather than catching NumberFormatException: Integer.parseInt
                // accepts a leading '+' and '-', and "1.-2.0" is not a version.
                if (part.charAt(c) < '0' || part.charAt(c) > '9') {
                    return Optional.empty();
                }
            }
            components[i] = Integer.parseInt(part);
        }
        return Optional.of(new AppVersion(components[0], components[1], components[2], components[3]));
    }

    @Override
    public int compareTo(AppVersion other) {
        int result = Integer.compare(major, other.major);
        if (result != 0) {
            return result;
        }
        result = Integer.compare(minor, other.minor);
        if (result != 0) {
            return result;
        }
        result = Integer.compare(patch, other.patch);
        if (result != 0) {
            return result;
        }
        return Integer.compare(build, other.build);
    }

    /** True when this version is at least {@code floor}. The question a minimum-version gate asks. */
    public boolean isAtLeast(AppVersion floor) {
        return compareTo(floor) >= 0;
    }

    /** True when this version is below {@code floor}. The question a forced-update gate asks. */
    public boolean isBelow(AppVersion floor) {
        return compareTo(floor) < 0;
    }

    /**
     * Renders three components, or four when a build number is present.
     *
     * <p>Not a round trip of the input: {@code 1.4} renders as {@code 1.4.0}, which is deliberate — the
     * canonical form is what should appear in a log so that two equal versions read as equal.
     */
    @Override
    public String toString() {
        return build == 0
                ? major + "." + minor + "." + patch
                : major + "." + minor + "." + patch + "." + build;
    }
}
