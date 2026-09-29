package com.nexora.platform.error;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.context.support.StaticMessageSource;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * A database outage is a {@code 503} with {@code Retry-After}, and on a search route it is
 * {@code SEARCH_UNAVAILABLE} so a client can say "search is unavailable, everything else works" (RB-33).
 */
class ProblemMapperDatabaseUnavailableTest {

    private final ProblemMapper mapper = new ProblemMapper(new StaticMessageSource());

    private static MockHttpServletRequest get(String path) {
        return new MockHttpServletRequest("GET", path);
    }

    @Test
    @DisplayName("an unreachable database on an ordinary route is DEPENDENCY_UNAVAILABLE, 503, Retry-After")
    void ordinaryRoute() {
        ResponseEntity<ErrorResponse> response = mapper.handleDatabaseUnavailable(
                new DataAccessResourceFailureException("connection refused"), get("/api/v1/feed"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(response.getHeaders().getFirst(HttpHeaders.RETRY_AFTER)).isEqualTo("5");
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().error().code()).isEqualTo(ErrorCode.DEPENDENCY_UNAVAILABLE.name());
    }

    @Test
    @DisplayName("a query timeout on a search route is SEARCH_UNAVAILABLE")
    void searchRoute() {
        ResponseEntity<ErrorResponse> response = mapper.handleDatabaseUnavailable(
                new QueryTimeoutException("statement timeout"), get("/api/v1/search/posts"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().error().code()).isEqualTo(ErrorCode.SEARCH_UNAVAILABLE.name());
    }

    @Test
    @DisplayName("the body never carries the driver's message")
    void noInternalsLeak() {
        ResponseEntity<ErrorResponse> response = mapper.handleDatabaseUnavailable(
                new DataAccessResourceFailureException("FATAL: password authentication failed for user nexora"),
                get("/api/v1/feed"));

        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().error().message()).doesNotContain("password").doesNotContain("FATAL");
    }

    @Test
    @DisplayName("search routes: the universal search and every module-owned search")
    void searchRoutes() {
        assertThat(ProblemMapper.isSearchRoute(get("/api/v1/search"))).isTrue();
        assertThat(ProblemMapper.isSearchRoute(get("/api/v1/search/users/suggest"))).isTrue();
        assertThat(ProblemMapper.isSearchRoute(get("/api/v1/communities/search"))).isTrue();
        assertThat(ProblemMapper.isSearchRoute(get("/api/v1/events/search"))).isTrue();
        assertThat(ProblemMapper.isSearchRoute(get("/api/v1/feed"))).isFalse();
        assertThat(ProblemMapper.isSearchRoute(get("/api/v1/searchable-thing"))).isFalse();
        assertThat(ProblemMapper.isSearchRoute(null)).isFalse();
    }
}
