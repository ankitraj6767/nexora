package com.nexora.users.domain;

import com.nexora.platform.persistence.TableExporter;
import com.nexora.platform.account.AccountErasure;
import com.nexora.platform.account.AccountExport;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Collectors;

/**
 * Reports, at startup, where the account-export surface disagrees with itself.
 *
 * <h2>Two questions, both of which are otherwise only answered by a complaint</h2>
 * <b>Do the declared columns still exist?</b> An export declares an allow-list, so a renamed column does not break
 * anything — it silently disappears from what somebody receives. That is the specific failure the allow-list trades
 * for its safety, and it is invisible unless something checks. This checks on every boot.
 *
 * <p><b>Does every module that erases also export?</b> The two answer the same question from opposite ends: erasure
 * asks what we hold so it can be destroyed, export asks what we hold so it can be handed over. A module that
 * implements one and not the other is usually claiming those answers differ — either keeping data it will not
 * disclose, or disclosing data it will not delete.
 *
 * <h2>Why this logs and does not fail the boot</h2>
 * {@code EndpointAuthorizationCoverage} refuses to start the application, and this deliberately does not, because
 * the two failures are not comparable. A handler with no authorization declaration is a hole somebody can walk
 * through right now. A drifted export declaration is a gap in a data right that affects the next person who asks,
 * and taking the API down for the entire user base in order to protect that is a worse outcome than the gap.
 *
 * <p>So the escalation is staged instead: this logs at {@code ERROR} and publishes
 * {@code nexora_export_declaration_drift}, and {@code DataExportWorker} calls the same check per export and fails
 * <em>that export</em> with a reason the person can read. Nothing produces a quietly shortened archive.
 *
 * <p>The pairing gap is a {@code WARN} rather than an {@code ERROR}, because a legitimate asymmetry exists and has
 * to stay expressible: {@code feed} erases a timeline and exports nothing, since a timeline is a cache of other
 * people's posts rather than a record of the person.
 */
@Component
public class AccountExportCoverage {

    private static final Logger log = LoggerFactory.getLogger(AccountExportCoverage.class);

    private final List<AccountExport> exporters;
    private final List<AccountErasure> erasers;
    private final TableExporter tableExporter;

    /** Held, not derived — a gauge registered against a local number is weakly referenced and stops updating. */
    private final AtomicLong driftCount = new AtomicLong();

    public AccountExportCoverage(List<AccountExport> exporters,
                                 List<AccountErasure> erasers,
                                 TableExporter tableExporter,
                                 MeterRegistry meterRegistry) {
        this.exporters = exporters;
        this.erasers = erasers;
        this.tableExporter = tableExporter;
        meterRegistry.gauge("nexora_export_declaration_drift", driftCount);
    }

    /**
     * Runs after the context is ready.
     *
     * <p>{@link ApplicationReadyEvent} rather than a constructor or {@code @PostConstruct}: the check queries
     * {@code information_schema}, so it needs a migrated schema and a live connection pool. Running it earlier
     * would either fail against a database Flyway has not finished with or, worse, pass against one.
     */
    @EventListener(ApplicationReadyEvent.class)
    public void report() {
        List<String> drift = checkDeclarations();
        driftCount.set(drift.size());

        if (drift.isEmpty()) {
            long datasets = exporters.size();
            long tables = exporters.stream()
                    .flatMap(exporter -> exporter.disclosedColumns().keySet().stream())
                    .distinct()
                    .count();
            long columns = exporters.stream()
                    .flatMap(exporter -> exporter.disclosedColumns().values().stream())
                    .mapToLong(List::size)
                    .sum();
            log.info("Account export coverage: {} participant(s) disclosing {} column(s) across {} table(s); "
                            + "every declaration matches the live schema",
                    datasets, columns, tables);
        } else {
            drift.forEach(problem -> log.error("Account export declaration drift: {}", problem));
            log.error("{} export declaration(s) no longer match the schema. Exports will fail with a stated "
                    + "reason rather than silently omitting these columns.", drift.size());
        }

        reportPairing();
    }

    /**
     * Every declared column that the live schema does not have.
     *
     * <p>Collects all of them rather than throwing on the first, because the useful output when a migration has
     * renamed something is the whole list. Fixing one, redeploying, and finding the next is how a ten-minute job
     * becomes an afternoon.
     */
    private List<String> checkDeclarations() {
        List<String> problems = new ArrayList<>();
        for (AccountExport exporter : exporters) {
            exporter.disclosedColumns().forEach((table, columns) -> {
                try {
                    tableExporter.assertColumnsExist(table, columns);
                } catch (IllegalStateException e) {
                    problems.add(exporter.participantName() + ": " + e.getMessage());
                }
            });
        }
        return problems;
    }

    /** Names modules that erase and do not export, or export and do not erase. */
    private void reportPairing() {
        Set<String> exporting = exporters.stream()
                .map(AccountExport::participantName)
                .collect(Collectors.toCollection(TreeSet::new));
        Set<String> erasing = erasers.stream()
                .map(AccountErasure::participantName)
                .collect(Collectors.toCollection(TreeSet::new));

        Set<String> erasesOnly = new TreeSet<>(erasing);
        erasesOnly.removeAll(exporting);
        Set<String> exportsOnly = new TreeSet<>(exporting);
        exportsOnly.removeAll(erasing);

        if (!erasesOnly.isEmpty()) {
            log.warn("Module(s) {} erase account data and export none. Either they hold nothing a person "
                            + "would recognise as theirs — which is true of a derived cache — or an export "
                            + "participant is missing.",
                    erasesOnly);
        }
        if (!exportsOnly.isEmpty()) {
            // The more serious direction of the two: disclosing data that no deletion removes.
            log.error("Module(s) {} export account data and erase none. That is data we will hand over and "
                            + "will not delete.",
                    exportsOnly);
        }
        if (erasesOnly.isEmpty() && exportsOnly.isEmpty()) {
            log.info("Account erasure and export participants pair exactly ({} module(s))", exporting.size());
        }
    }

    /** The participants, in archive order. Exposed for diagnostics rather than for behaviour. */
    List<AccountExport> participantsInOrder() {
        return exporters.stream()
                .sorted(Comparator.comparingInt(AccountExport::order)
                        .thenComparing(AccountExport::participantName))
                .toList();
    }
}
