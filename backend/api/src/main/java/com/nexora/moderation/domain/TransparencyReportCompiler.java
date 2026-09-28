package com.nexora.moderation.domain;

import com.nexora.moderation.api.ReportReason;
import com.nexora.moderation.api.TransparencyStatistics;
import com.nexora.moderation.infrastructure.TransparencyStatisticsStore;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/**
 * Turns raw moderation counts into a publishable, suppressed report.
 *
 * <h2>Suppression</h2>
 * <ul>
 *   <li><b>Primary:</b> any count under {@link #SUPPRESSION_THRESHOLD} — zero included — is published as
 *       {@code "<10"}. Zero is not special-cased: "no reports of X this quarter" is a count like any other, and
 *       publishing exact zeros would let a reader tell a suppressed 3 from a genuine 0.</li>
 *   <li><b>Complementary:</b> when a breakdown has exactly one suppressed cell and its total is published, the
 *       hidden value is the total minus the rest. The smallest published cell is then suppressed as well, so the
 *       subtraction yields only the sum of two cells.</li>
 *   <li><b>Every known category is listed</b>, empty ones included, so which categories appear says nothing.</li>
 *   <li>The median time to decision is withheld when fewer than the threshold of cases were decided: a median of
 *       three cases is close to being one of them.</li>
 * </ul>
 */
@Component
public class TransparencyReportCompiler implements TransparencyStatistics {

    private final TransparencyStatisticsStore store;

    public TransparencyReportCompiler(TransparencyStatisticsStore store) {
        this.store = store;
    }

    @Override
    @Transactional(readOnly = true)
    public Report compile(LocalDate periodStart, LocalDate periodEnd) {
        TransparencyStatisticsStore.Raw raw = store.count(
                periodStart.atStartOfDay(ZoneOffset.UTC).toInstant(),
                periodEnd.plusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant());
        return build(periodStart, periodEnd, raw, SUPPRESSION_THRESHOLD);
    }

    /** Pure, so the suppression rules are testable without a database. */
    static Report build(LocalDate periodStart, LocalDate periodEnd, TransparencyStatisticsStore.Raw raw, int k) {
        List<String> reasons = names(ReportReason.values(), Enum::name);
        List<String> sources = names(CaseEntity.SourceType.values(), Enum::name);
        List<String> actions = names(DecisionEntity.Action.values(), Enum::name);
        List<String> outcomes = names(AppealEntity.Outcome.values(), Enum::name);

        Map<String, Long> decisionsByAction = new LinkedHashMap<>();
        Map<String, Long> decisionsByReason = new LinkedHashMap<>();
        long decisionTotal = 0;
        long reversed = 0;
        for (TransparencyStatisticsStore.DecisionCount cell : raw.decisions()) {
            decisionsByAction.merge(cell.action(), cell.count(), Long::sum);
            decisionsByReason.merge(cell.reason(), cell.count(), Long::sum);
            decisionTotal += cell.count();
            reversed += cell.reversed();
        }
        long reportTotal = sum(raw.reportsByReason());
        long caseTotal = sum(raw.casesBySource());
        long appealsDecided = sum(raw.appealOutcomes());
        long decidedCases = raw.timing().decidedCases();

        return new Report(periodStart, periodEnd, k,
                new Table(Cell.of(reportTotal, k), table(reasons, raw.reportsByReason(), reportTotal, k)),
                new Table(Cell.of(caseTotal, k), table(sources, raw.casesBySource(), caseTotal, k)),
                new Decisions(Cell.of(decisionTotal, k),
                        table(actions, decisionsByAction, decisionTotal, k),
                        table(reasons, decisionsByReason, decisionTotal, k),
                        Cell.of(reversed, k)),
                new Appeals(Cell.of(raw.appealsFiled(), k), Cell.of(appealsDecided, k),
                        Cell.of(raw.appealOutcomes().getOrDefault("OVERTURNED", 0L), k),
                        table(outcomes, raw.appealOutcomes(), appealsDecided, k)),
                new TimeToDecision(Cell.of(decidedCases, k),
                        decidedCases >= k ? raw.timing().medianSeconds() : null),
                new GeoRestrictions(Cell.of(raw.geoRestrictions(), k),
                        Cell.of(raw.geoRestrictionsFromLegalNotices(), k)));
    }

    /**
     * One suppressed breakdown: every known category in order, then any value the database holds that the enum no
     * longer names (so a retired category still adds up).
     */
    static Map<String, Cell> table(List<String> known, Map<String, Long> counts, long total, int k) {
        Map<String, Long> all = new LinkedHashMap<>();
        known.forEach(name -> all.put(name, 0L));
        counts.forEach((name, n) -> all.merge(name == null ? "UNKNOWN" : name, n, Long::sum));

        Map<String, Cell> cells = new LinkedHashMap<>();
        all.forEach((name, n) -> cells.put(name, Cell.of(n, k)));

        long suppressed = cells.values().stream().filter(Cell::isSuppressed).count();
        if (suppressed == 1 && total >= k) {
            cells.entrySet().stream()
                    .filter(entry -> !entry.getValue().isSuppressed())
                    .min((a, b) -> Long.compare(a.getValue().value(), b.getValue().value()))
                    .ifPresent(smallest -> cells.put(smallest.getKey(), Cell.suppressed(k)));
        }
        return Collections.unmodifiableMap(cells);
    }

    private static long sum(Map<String, Long> counts) {
        return counts.values().stream().mapToLong(Long::longValue).sum();
    }

    private static <E> List<String> names(E[] values, Function<E, String> name) {
        List<String> out = new ArrayList<>(values.length);
        for (E value : values) {
            out.add(name.apply(value));
        }
        return out;
    }
}
