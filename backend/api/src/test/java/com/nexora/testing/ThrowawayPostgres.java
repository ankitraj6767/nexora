package com.nexora.testing;

import org.flywaydb.core.Flyway;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;

import javax.sql.DataSource;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * A disposable PostgreSQL for tests that must run real SQL, migrated once per JVM from {@code database/migrations}.
 *
 * <p>Opt-in through {@code NEXORA_TEST_PG_URL} (plus {@code NEXORA_TEST_PG_USER} / {@code NEXORA_TEST_PG_PASSWORD},
 * default {@code postgres} / {@code x}), so a normal build does not need a database and a test class using this is
 * annotated {@code @EnabledIfEnvironmentVariable(named = "NEXORA_TEST_PG_URL", matches = ".+")}. Point it only at a
 * database that may be thrown away — for example
 * {@code docker run --rm -d -p 55998:5432 -e POSTGRES_PASSWORD=x postgres:16} and
 * {@code NEXORA_TEST_PG_URL=jdbc:postgresql://localhost:55998/postgres} — never at the development database: the
 * migrations run as the connecting role, and the tests truncate the tables they use.
 */
public final class ThrowawayPostgres {

    public static final String URL_ENV = "NEXORA_TEST_PG_URL";

    private static DataSource dataSource;

    private ThrowawayPostgres() {
    }

    /** The migrated database. */
    public static synchronized DataSource dataSource() {
        if (dataSource == null) {
            String url = System.getenv(URL_ENV);
            if (url == null || url.isBlank()) {
                throw new IllegalStateException(URL_ENV + " is not set");
            }
            String user = env("NEXORA_TEST_PG_USER", "postgres");
            String password = env("NEXORA_TEST_PG_PASSWORD", "x");
            // Pooled: a DriverManager source opens a new authenticated connection per statement, which turns a
            // verification walk of sixteen shards into minutes.
            com.zaxxer.hikari.HikariDataSource ds = new com.zaxxer.hikari.HikariDataSource();
            ds.setJdbcUrl(url);
            ds.setUsername(user);
            ds.setPassword(password);
            ds.setMaximumPoolSize(4);
            Flyway.configure()
                    .dataSource(ds)
                    .locations("filesystem:" + migrations())
                    .cleanDisabled(true)
                    .load()
                    .migrate();
            dataSource = ds;
        }
        return dataSource;
    }

    public static JdbcTemplate jdbc() {
        return new JdbcTemplate(dataSource());
    }

    public static DataSourceTransactionManager transactions() {
        return new DataSourceTransactionManager(dataSource());
    }

    private static Path migrations() {
        Path dir = Path.of("").toAbsolutePath();
        while (dir != null) {
            Path candidate = dir.resolve("database/migrations");
            if (Files.isDirectory(candidate)) {
                return candidate;
            }
            dir = dir.getParent();
        }
        throw new IllegalStateException("database/migrations not found above " + Path.of("").toAbsolutePath());
    }

    private static String env(String name, String fallback) {
        String value = System.getenv(name);
        return value == null || value.isBlank() ? fallback : value;
    }
}
