package com.nexora.moderation.domain;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.nexora.moderation.api.TransparencyStatistics;
import com.nexora.moderation.api.TransparencyStatistics.Cell;
import com.nexora.moderation.infrastructure.TransparencyStatisticsStore;
import com.nexora.platform.error.NexoraException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatNoException;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Suppression rules for the transparency report. No database: {@code build} is pure. */
@DisplayName("transparency report suppression")
class TransparencyReportCompilerTest {

    private static final int K = TransparencyStatistics.SUPPRESSION_THRESHOLD;
    private static final LocalDate START = LocalDate.of(2026, 1, 1);
    private static final LocalDate END = LocalDate.of(2026, 3, 31);

    @Test
    @DisplayName("every cell under 10 — zero included — is published as \"<10\", and values are never retained")
    void primarySuppression() {
        Cell small = Cell.of(9, K);
        Cell zero = Cell.of(0, K);
        Cell big = Cell.of(10, K);

        assertThat(small.json()).isEqualTo("<10");
        assertThat(small.value()).isNull();
        assertThat(zero.json()).isEqualTo("<10");
        assertThat(big.json()).isEqualTo(10L);
    }

    @Test
    @DisplayName("a single hidden cell under a published total takes the smallest published cell with it")
    void complementarySuppression() {
        Map<String, Cell> table = TransparencyReportCompiler.table(List.of("A", "B", "C"),
                Map.of("A", 100L, "B", 40L, "C", 3L), 143, K);

        assertThat(table.get("C").isSuppressed()).isTrue();
        assertThat(table.get("B").isSuppressed()).as("next-smallest, so 143 - 100 gives only B + C").isTrue();
        assertThat(table.get("A").json()).isEqualTo(100L);
    }

    @Test
    @DisplayName("lists every known category even when empty, and keeps values the enum no longer names")
    void listsEveryCategory() {
        Map<String, Cell> table = TransparencyReportCompiler.table(List.of("A", "B"),
                Map.of("RETIRED", 12L), 12, K);

        assertThat(table).containsOnlyKeys("A", "B", "RETIRED");
    }

    @Test
    @DisplayName("builds the whole report; the median is withheld under the threshold")
    void buildsTheReport() throws Exception {
        TransparencyStatisticsStore.Raw raw = new TransparencyStatisticsStore.Raw(
                Map.of("SPAM", 250L, "HATE_SPEECH", 4L),
                Map.of("USER_REPORT", 120L, "LEGAL_NOTICE", 2L),
                List.of(new TransparencyStatisticsStore.DecisionCount("CONTENT_REMOVAL", "SPAM", 80, 3),
                        new TransparencyStatisticsStore.DecisionCount("GEO_RESTRICTION", "LEGAL_REMOVAL_REQUEST", 2, 0)),
                15, Map.of("UPHELD", 11L, "OVERTURNED", 1L),
                new TransparencyStatisticsStore.Timing(6, 3600L),
                2, 2);

        TransparencyStatistics.Report report = TransparencyReportCompiler.build(START, END, raw, K);

        assertThat(report.reports().total().json()).isEqualTo(254L);
        assertThat(report.decisions().byAction().get("CONTENT_REMOVAL").json()).isEqualTo(80L);
        assertThat(report.decisions().byAction().get("GEO_RESTRICTION").isSuppressed()).isTrue();
        assertThat(report.appeals().overturned().isSuppressed()).isTrue();
        assertThat(report.timeToDecision().medianSeconds()).as("6 decided cases").isNull();
        assertThat(report.geoRestrictions().total().isSuppressed()).isTrue();

        JsonNode json = new ObjectMapper().registerModule(new JavaTimeModule()).valueToTree(report);
        assertThat(json.at("/reports/total").asLong()).isEqualTo(254);
        assertThat(json.at("/reports/breakdown/HATE_SPEECH").asText()).isEqualTo("<10");
        assertThat(json.toString()).doesNotContain("\"value\"").doesNotContain("suppressedAs");
    }

    @Test
    @DisplayName("only complete periods of at most a year")
    void periodRules() {
        LocalDate today = LocalDate.of(2026, 4, 2);

        assertThatNoException().isThrownBy(() -> TransparencyReportService.validatePeriod(START, END, today));
        assertThatThrownBy(() -> TransparencyReportService.validatePeriod(END, START, today))
                .isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> TransparencyReportService.validatePeriod(START, today, today))
                .as("today has not finished").isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> TransparencyReportService.validatePeriod(START.minusYears(2), END, today))
                .isInstanceOf(NexoraException.class);
    }
}
