package com.nexora.architecture;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The application connects as a non-owner member of {@code nexora_app} (V1050), which cannot run DDL. The only
 * ownership-requiring operations go through {@code nexora_ensure_month_partition} / {@code nexora_drop_month_partition}.
 * A string literal issuing {@code DROP TABLE}, {@code TRUNCATE} or {@code ALTER TABLE} from Java would fail at runtime
 * under that role — {@code AnalyticsEventStore.dropPartitionsBefore} was exactly that, and nothing noticed because
 * nothing called it. This keeps a new one from appearing.
 */
@DisplayName("no runtime DDL in application SQL")
class NoRuntimeDdlArchTest {

    /** A DDL keyword inside a Java string literal or text block line (comments are skipped). */
    private static final Pattern DDL = Pattern.compile(
            "(?i)\\b(DROP\\s+TABLE|TRUNCATE\\s+(TABLE\\s+)?[a-z_]|ALTER\\s+TABLE|CREATE\\s+TABLE|DETACH\\s+PARTITION)\\b");

    @Test
    @DisplayName("no main source issues DROP/TRUNCATE/ALTER/CREATE TABLE")
    void noDdlLiterals() throws IOException {
        List<String> offenders = new ArrayList<>();
        for (Path root : List.of(Path.of("src/main/java"), Path.of("../platform/src/main/java"),
                Path.of("../workers/src/main/java"), Path.of("../realtime/src/main/java"))) {
            if (!Files.isDirectory(root)) {
                continue;
            }
            try (Stream<Path> files = Files.walk(root)) {
                for (Path file : files.filter(path -> path.toString().endsWith(".java")).toList()) {
                    List<String> lines = Files.readAllLines(file);
                    for (int i = 0; i < lines.size(); i++) {
                        String line = lines.get(i).strip();
                        if (line.startsWith("*") || line.startsWith("//") || line.startsWith("/*")) {
                            continue;
                        }
                        if (DDL.matcher(line).find()) {
                            offenders.add(file + ":" + (i + 1) + "  " + line);
                        }
                    }
                }
            }
        }
        assertThat(offenders).as("runtime DDL the application role cannot execute").isEmpty();
    }
}
