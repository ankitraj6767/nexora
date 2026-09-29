package com.nexora.moderation.domain;

import com.nexora.moderation.infrastructure.ModerationQueryStore;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.Role;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.time.Instant;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The queue peek's server-side filters: every value that does not parse is refused naming its field, and the
 * country filter needs the PII read.
 */
@DisplayName("queue filters")
class QueueFilterTest {

    private static final NexoraPrincipal MODERATOR = principal(Role.MODERATOR,
            Set.of(Permission.MODERATION_QUEUE_READ));
    private static final NexoraPrincipal SENIOR = principal(Role.SENIOR_MODERATOR,
            Set.of(Permission.MODERATION_QUEUE_READ, Permission.USERS_PII_READ_CASE));

    @Test
    @DisplayName("no parameters is the empty filter")
    void empty() {
        QueueFilter filter = QueueFilter.parse(MODERATOR, null, " ", "", null, null, null);
        assertThat(filter).isEqualTo(QueueFilter.NONE);
        assertThat(filter.isEmpty()).isTrue();
    }

    @Test
    @DisplayName("normalises every value it accepts")
    void normalises() {
        QueueFilter filter = QueueFilter.parse(SENIOR, 4, "spam", "user", " in ", "HI", "overdue");

        assertThat(filter.minSeverity()).isEqualTo(4);
        assertThat(filter.reason()).isEqualTo("SPAM");
        assertThat(filter.targetType()).isEqualTo("PROFILE");
        assertThat(filter.country()).isEqualTo("IN");
        assertThat(filter.language()).isEqualTo("hi");
        assertThat(filter.overdueOnly()).isTrue();
        assertThat(filter.escalatedOnly()).isFalse();
        assertThat(filter.asAuditMap()).containsEntry("country", "IN").containsEntry("severity", "4");
    }

    @Nested
    @DisplayName("refuses, naming the field")
    class Refusals {

        @ParameterizedTest
        @ValueSource(ints = {0, 6, -1})
        @DisplayName("a severity outside 1..5")
        void severity(int severity) {
            assertField(() -> QueueFilter.parse(MODERATOR, severity, null, null, null, null, null), "severity");
        }

        @Test
        @DisplayName("an unknown reason")
        void reason() {
            assertField(() -> QueueFilter.parse(MODERATOR, null, "NOT_A_REASON", null, null, null, null),
                    "reason");
        }

        @Test
        @DisplayName("an unknown target type")
        void targetType() {
            assertField(() -> QueueFilter.parse(MODERATOR, null, null, "TWEET", null, null, null), "targetType");
        }

        @ParameterizedTest
        @ValueSource(strings = {"IND", "1N", "I", "in-IN"})
        @DisplayName("a country that is not ISO 3166 alpha-2")
        void country(String country) {
            assertField(() -> QueueFilter.parse(SENIOR, null, null, null, country, null, null), "country");
        }

        @ParameterizedTest
        @ValueSource(strings = {"hi-IN", "h", "hindi", "h1", "pt_BR"})
        @DisplayName("a language that is not a bare two- or three-letter code")
        void language(String language) {
            assertField(() -> QueueFilter.parse(MODERATOR, null, null, null, null, language, null), "language");
        }

        @Test
        @DisplayName("an unknown 'only'")
        void only() {
            assertField(() -> QueueFilter.parse(MODERATOR, null, null, null, null, null, "mine"), "only");
        }
    }

    @Test
    @DisplayName("the country filter is a 403 without users:pii:read:case, not an unfiltered page")
    void countryNeedsPiiRead() {
        assertThatThrownBy(() -> QueueFilter.parse(MODERATOR, null, null, null, "IN", null, null))
                .isInstanceOfSatisfying(NexoraException.class,
                        e -> assertThat(e.code()).isEqualTo(ErrorCode.FORBIDDEN));
        // Language needs no more than the queue read.
        assertThat(QueueFilter.parse(MODERATOR, null, null, null, null, "ta", null).language()).isEqualTo("ta");
    }

    @Test
    @DisplayName("message cases can be filtered for, like any other target type")
    void messageTargetType() {
        assertThat(QueueFilter.parse(MODERATOR, null, null, "message", null, null, null).targetType())
                .isEqualTo("MESSAGE");
    }

    @Test
    @DisplayName("the claim-order cursor key round-trips at full precision")
    void cursorKeyRoundTrips() {
        ModerationQueryStore.QueueKeyed row = new ModerationQueryStore.QueueKeyed(Uuid7.generate(), 1, 87,
                Instant.parse("2026-09-18T14:00:00.123456Z"), Instant.parse("2026-09-18T10:00:00.000001Z"));
        String key = QueueBrowseService.sortKeyOf(row);
        ModerationQueryStore.QueueKeyed back = QueueBrowseService.keyOf(new com.nexora.platform.pagination.Cursor(
                key, row.id(), Uuid7.generate(), QueueBrowseService.ENDPOINT, "hash", Instant.now()));
        assertThat(back).isEqualTo(row);
    }

    @Test
    @DisplayName("the page size is clamped to 1..50")
    void limit() {
        assertThat(QueueBrowseService.clamp(null)).isEqualTo(QueueBrowseService.DEFAULT_LIMIT);
        assertThat(QueueBrowseService.clamp(0)).isEqualTo(1);
        assertThat(QueueBrowseService.clamp(500)).isEqualTo(QueueBrowseService.MAX_LIMIT);
    }

    @Test
    @DisplayName("the subject locale stored on a case normalises the account's own values, or drops them")
    void subjectLocale() {
        assertThat(SubjectLocale.of("in", "hi-IN")).isEqualTo(new SubjectLocale("IN", "hi"));
        assertThat(SubjectLocale.of(null, "pt_BR")).isEqualTo(new SubjectLocale(null, "pt"));
        assertThat(SubjectLocale.of("India", "not a locale")).isEqualTo(SubjectLocale.UNKNOWN);
        assertThat(SubjectLocale.of((com.nexora.identity.api.AccountDirectory.Account) null))
                .isEqualTo(SubjectLocale.UNKNOWN);
    }

    private static void assertField(org.assertj.core.api.ThrowableAssert.ThrowingCallable call, String field) {
        assertThatThrownBy(call).isInstanceOfSatisfying(NexoraException.class, e -> {
            assertThat(e.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
            assertThat(e.details()).extracting(NexoraException.FieldError::field).containsExactly(field);
        });
    }

    private static NexoraPrincipal principal(Role role, Set<String> permissions) {
        return new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), Set.of(role), permissions,
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T3,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("password", "totp"), null, null, "en", null);
    }
}
