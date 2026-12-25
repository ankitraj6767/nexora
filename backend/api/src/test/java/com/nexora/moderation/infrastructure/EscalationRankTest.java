package com.nexora.moderation.infrastructure;

import com.nexora.moderation.domain.CaseEntity.Escalation;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.jpa.repository.Query;

import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Claim order's first key: an explicit escalation rank, identical in the claim, the peek and the console's pages.
 *
 * <p>The regression this guards: {@code ORDER BY escalation_flag DESC} sorts text, {@code 'NONE' > 'IMMEDIATE'},
 * so every ordinary case was claimed before any child-safety case.
 */
@DisplayName("moderation: escalation rank in claim order")
class EscalationRankTest {

    @Test
    @DisplayName("IMMEDIATE ranks before NONE, and the text order it replaces did not")
    void immediateFirst() {
        assertThat(Escalation.IMMEDIATE.queueRank()).isLessThan(Escalation.NONE.queueRank());
        // Mirrors V1076's generated column exactly: CASE escalation_flag WHEN 'IMMEDIATE' THEN 0 ELSE 1 END.
        assertThat(Escalation.IMMEDIATE.queueRank()).isZero();
        assertThat(Escalation.NONE.queueRank()).isEqualTo(1);

        List<Escalation> byRank = Arrays.stream(Escalation.values())
                .sorted(Comparator.comparingInt(Escalation::queueRank)).toList();
        assertThat(byRank.getFirst()).isEqualTo(Escalation.IMMEDIATE);

        // The old sort: text descending. Kept as a statement of why the rank exists.
        List<String> textDesc = Arrays.stream(Escalation.values()).map(Enum::name)
                .sorted(Comparator.reverseOrder()).toList();
        assertThat(textDesc.getFirst()).isEqualTo("NONE");
    }

    @Test
    @DisplayName("claim and peek spell the same ORDER BY, on the rank, never on the flag's text")
    void claimAndPeekAgree() throws NoSuchMethodException {
        String claim = orderBy("claimNext");
        String peek = orderBy("peekQueue");

        assertThat(claim).isEqualTo(peek);
        assertThat(claim).startsWith("c.escalationrank asc").doesNotContain("escalationflag");
    }

    @Test
    @DisplayName("the console's JDBC pages use the claim order, column for column")
    void jdbcPagesMatchJpql() throws NoSuchMethodException {
        String jdbc = ModerationQueryStore.CLAIM_ORDER.toLowerCase(Locale.ROOT).replace("_", "");
        assertThat(jdbc).isEqualTo(orderBy("claimNext"));
        assertThat(ModerationQueryStore.CLAIM_ORDER).doesNotContain("escalation_flag");
    }

    /** The ORDER BY clause of a repository query, lower-cased with property/column spelling normalised. */
    private static String orderBy(String method) throws NoSuchMethodException {
        String jpql = CaseRepository.class.getMethod(method, String.class, java.util.UUID.class, java.util.Collection.class,
                org.springframework.data.domain.Limit.class).getAnnotation(Query.class).value();
        String clause = jpql.substring(jpql.indexOf("ORDER BY") + "ORDER BY".length()).strip();
        return clause.toLowerCase(Locale.ROOT).replaceAll("\\s+", " ");
    }
}
