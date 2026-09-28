package com.nexora.testing;

import com.nexora.platform.persistence.migrate.MigrateOnlyTask;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The one-off migrate task against a brand-new database on the throwaway server: migrates to the latest version,
 * exits 0, is idempotent, ignores {@code NEXORA_FLYWAY_ENABLED=false}-style configuration, and exits 1 on failure.
 */
@EnabledIfEnvironmentVariable(named = ThrowawayPostgres.URL_ENV, matches = ".+")
@DisplayName("migrate task: runs Flyway and exits (PostgreSQL)")
class MigrateOnlyTaskDbTest {

    private final String database = "nx_migrate_" + Long.toHexString(System.nanoTime());
    private JdbcTemplate admin;
    private String url;

    @BeforeEach
    void create() {
        admin = ThrowawayPostgres.jdbc();
        admin.execute("CREATE DATABASE " + database);
        String base = System.getenv(ThrowawayPostgres.URL_ENV);
        url = base.substring(0, base.lastIndexOf('/') + 1) + database;
    }

    @AfterEach
    void drop() {
        admin.execute("DROP DATABASE IF EXISTS " + database + " WITH (FORCE)");
    }

    private static Path migrations() {
        Path dir = Path.of("").toAbsolutePath();
        while (dir != null && !Files.isDirectory(dir.resolve("database/migrations"))) {
            dir = dir.getParent();
        }
        assertThat(dir).isNotNull();
        return dir.resolve("database/migrations");
    }

    private int run(String password) {
        return MigrateOnlyTask.run(new String[]{
                MigrateOnlyTask.FLAG,
                "--spring.flyway.url=" + url,
                "--spring.flyway.user=postgres",
                "--spring.flyway.password=" + password,
                "--spring.flyway.locations=filesystem:" + migrations(),
                // What the services run with. The task must migrate regardless.
                "--spring.flyway.enabled=false",
        });
    }

    @Test
    @DisplayName("migrates a new database to the latest version, idempotently")
    void migrates() throws Exception {
        assertThat(run("x")).isZero();

        JdbcTemplate target = new JdbcTemplate(new DriverManagerDataSource(url, "postgres", "x"));
        String latest;
        try (Stream<Path> files = Files.list(migrations())) {
            latest = files.map(path -> path.getFileName().toString())
                    .filter(name -> name.matches("V\\d+__.*\\.sql"))
                    .map(name -> name.substring(1, name.indexOf("__")))
                    .max(java.util.Comparator.comparingInt(Integer::parseInt))
                    .orElseThrow();
        }
        assertThat(target.queryForObject(
                "SELECT max(version::int) FROM flyway_schema_history WHERE success", Integer.class))
                .isEqualTo(Integer.parseInt(latest));
        assertThat(target.queryForObject("SELECT count(*) FROM flyway_schema_history WHERE NOT success",
                Long.class)).isZero();

        assertThat(run("x")).as("a second run has nothing to do and still succeeds").isZero();
    }

    @Test
    @DisplayName("a failure is exit status 1, not an exception or a silent success")
    void failsLoudly() {
        assertThat(run("wrong-password")).isEqualTo(1);
    }
}
