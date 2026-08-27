package com.nexora.platform.security;

import java.time.Clock;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Request-scoped inputs available to a {@link Guard}.
 *
 * <p>Deliberately narrow. A guard gets path variables, a small allow-list of headers, and the clock —
 * and nothing else. In particular it gets <b>no access to the request body</b>, because a
 * client-supplied field must never influence an authorization decision
 * ({@code THREAT_MODEL.md} T-05).
 *
 * @param pathVariables resolved path variables, e.g. {@code {postId: 018f…}}
 * @param queryParams   first value per query parameter
 * @param method        HTTP method
 * @param routeTemplate the URI template (e.g. {@code /api/v1/posts/{postId}}), not the raw path, so it
 *                      is safe to use as a metric label
 * @param justification the {@code X-Nexora-Justification} header, required for privileged staff actions
 * @param clock         injected so guards with a time component ({@code WithinEditWindow},
 *                      {@code StepUpRecent}) are deterministic in tests
 */
public record GuardContext(
        Map<String, String> pathVariables,
        Map<String, String> queryParams,
        String method,
        String routeTemplate,
        String justification,
        Clock clock
) {

    public Instant now() {
        return clock.instant();
    }

    public Optional<String> pathVariable(String name) {
        return Optional.ofNullable(pathVariables.get(name));
    }

    /**
     * Parses a path variable as a UUID.
     *
     * <p>Returns empty rather than throwing on a malformed value: a guard should deny, not blow up,
     * when given nonsense — and the resulting {@code 404} is also the correct privacy answer.
     */
    public Optional<UUID> pathUuid(String name) {
        return pathVariable(name).flatMap(GuardContext::parseUuid);
    }

    public Optional<String> queryParam(String name) {
        return Optional.ofNullable(queryParams.get(name));
    }

    public boolean hasJustification(int minLength) {
        return justification != null && justification.strip().length() >= minLength;
    }

    private static Optional<UUID> parseUuid(String raw) {
        try {
            return Optional.of(UUID.fromString(raw));
        } catch (IllegalArgumentException e) {
            return Optional.empty();
        }
    }

    /** For unit tests and for worker-side re-authorization, where there is no HTTP request. */
    public static GuardContext of(Clock clock) {
        return new GuardContext(Map.of(), Map.of(), "INTERNAL", "internal", null, clock);
    }
}
