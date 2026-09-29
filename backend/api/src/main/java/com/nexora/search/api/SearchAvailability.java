package com.nexora.search.api;

/**
 * Whether search's own queries have been failing recently, for {@code GET /api/v1/meta/status}.
 *
 * <p>An in-process observation, not a probe and not a new dependency: it reports what this instance's search
 * queries have been doing over the last minute. Each instance answers for itself, which is also what the client
 * talking to it experiences. See {@code search.domain.SearchHealth} for the exact rule.
 */
public interface SearchAvailability {

    /** True while recent search-index queries on this instance are mostly failing. */
    boolean degraded();
}
