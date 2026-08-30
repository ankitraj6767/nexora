package com.nexora.platform.persistence;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Asserts the worker knows about every partitioned table.
 *
 * <h2>Why this test earns its keep</h2>
 * The list in {@link PartitionProvisioningWorker#PARTITIONED_TABLES} is hand-maintained, and the
 * consequence of it being incomplete is delayed by months: a table with no future partitions keeps
 * accepting writes until the last pre-created month elapses, then refuses every insert with "no partition
 * of relation found for row". For {@code security_audit_event} that means every audited administrative
 * action fails, because {@code AuditWriter} deliberately rolls its caller back.
 *
 * <p>So the failure mode of forgetting is an outage on a fuse nobody is watching. This turns it into a
 * build failure at the moment the table is added.
 */
class PartitionProvisioningWorkerTest {

    @Test
    @DisplayName("every RANGE-partitioned table in the migrations is provisioned")
    void everyPartitionedTableIsCovered() throws IOException {
        List<String> declared = partitionedTablesInMigrations();

        assertThat(declared)
                .as("the migration scan found nothing, so this test would pass vacuously")
                .isNotEmpty();

        assertThat(PartitionProvisioningWorker.PARTITIONED_TABLES)
                .as("these tables are PARTITION BY RANGE in the migrations but nothing creates future "
                        + "partitions for them; inserts will begin failing once the pre-created months "
                        + "elapse")
                .containsAll(declared);
    }

    @Test
    @DisplayName("the worker does not claim tables that are not partitioned")
    void noPhantomTables() throws IOException {
        // The other direction. A table listed here but not partitioned would make
        // nexora_ensure_month_partition fail on every run, filling the log with errors that look like a
        // permissions problem.
        List<String> declared = partitionedTablesInMigrations();

        assertThat(declared).containsAll(PartitionProvisioningWorker.PARTITIONED_TABLES);
    }

    /**
     * Finds {@code CREATE TABLE x (...) PARTITION BY RANGE} across the migrations.
     *
     * <p>Reads the migrations rather than {@code pg_partitioned_table} so the test needs no database and
     * runs in the unit suite. The trade is that it depends on the DDL's formatting; the pattern is
     * deliberately loose about whitespace and it asserts a non-empty result so a formatting change that
     * broke the parser fails loudly instead of passing vacuously.
     */
    private static List<String> partitionedTablesInMigrations() throws IOException {
        Path migrations = repositoryRoot().resolve("database/migrations");
        assertThat(migrations).exists();

        Pattern pattern = Pattern.compile(
                "CREATE\\s+TABLE\\s+(\\w+)\\s*\\((?:[^;]*?)\\)\\s*PARTITION\\s+BY\\s+RANGE",
                Pattern.CASE_INSENSITIVE | Pattern.DOTALL);

        List<String> tables = new ArrayList<>();
        try (Stream<Path> files = Files.list(migrations)) {
            List<Path> sqlFiles = files
                    .filter(path -> path.getFileName().toString().endsWith(".sql"))
                    .sorted()
                    .toList();
            for (Path file : sqlFiles) {
                Matcher matcher = pattern.matcher(Files.readString(file));
                while (matcher.find()) {
                    tables.add(matcher.group(1).toLowerCase(java.util.Locale.ROOT));
                }
            }
        }
        return tables;
    }

    private static Path repositoryRoot() {
        Path candidate = Path.of("").toAbsolutePath();
        for (int depth = 0; depth < 8 && candidate != null; depth++) {
            if (Files.exists(candidate.resolve("pnpm-workspace.yaml"))) {
                return candidate;
            }
            candidate = candidate.getParent();
        }
        throw new IllegalStateException("Could not locate the repository root from "
                + Path.of("").toAbsolutePath());
    }
}
