package com.nexora.platform.persistence;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Reports, once at startup, whether the application's database login can modify the audit log.
 *
 * <p>The append-only design's grant layer (V1011, V1050) binds only a role that is not the table owner and not a
 * member of it. Whether that is true is a property of the deployment — which credentials were injected — not of
 * the code, so it is checked against the live database rather than assumed:
 *
 * <ul>
 *   <li>{@code acts_as_owner}: the login is the owner of {@code security_audit_event} or inherits from it, so
 *       REVOKE does not apply to it;</li>
 *   <li>{@code can_update}: the login holds {@code UPDATE} on it by any route.</li>
 * </ul>
 *
 * Either is logged at WARN and exported as {@code nexora_db_app_role_privileged} = 1, which is alertable. Never
 * fails startup: an environment that has not yet bootstrapped the dedicated role ({@code docs/operations/DATABASE_ACCESS.md} §2.3) still runs, with
 * the trigger as the enforcing layer, and says so.
 */
@Component
@ConditionalOnProperty(name = "nexora.datasource.role-check.enabled", matchIfMissing = true)
public class DatabaseRoleCheck implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(DatabaseRoleCheck.class);

    static final String QUERY = """
            SELECT current_user::text,
                   pg_has_role(current_user, c.relowner, 'USAGE') AS acts_as_owner,
                   has_table_privilege(current_user, c.oid, 'UPDATE') AS can_update
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = current_schema()
               AND c.relname = 'security_audit_event'
            """;

    private final ObjectProvider<JdbcTemplate> jdbc;
    private final AtomicInteger privileged = new AtomicInteger(-1);

    public DatabaseRoleCheck(ObjectProvider<JdbcTemplate> jdbc, ObjectProvider<MeterRegistry> meters) {
        this.jdbc = jdbc;
        MeterRegistry registry = meters.getIfAvailable();
        if (registry != null) {
            Gauge.builder("nexora_db_app_role_privileged", privileged, AtomicInteger::get)
                    .description("1 when the application login can modify security_audit_event through grants "
                                 + "(owner or UPDATE); 0 when the grant layer is in force; -1 before the check")
                    .register(registry);
        }
    }

    @Override
    public void run(ApplicationArguments args) {
        JdbcTemplate template = jdbc.getIfAvailable();
        if (template == null) {
            return;
        }
        try {
            List<Object[]> rows = template.query(QUERY, (rs, n) -> new Object[]{
                    rs.getString(1), rs.getBoolean(2), rs.getBoolean(3)});
            if (rows.isEmpty()) {
                return;
            }
            Object[] row = rows.get(0);
            boolean owner = (Boolean) row[1];
            boolean canUpdate = (Boolean) row[2];
            privileged.set(owner || canUpdate ? 1 : 0);
            if (owner || canUpdate) {
                log.warn("Database login '{}' {} security_audit_event: the grant layer of the append-only audit log "
                         + "is NOT in force and only the trigger protects it. Connect as a non-owner member of "
                         + "nexora_app (SPRING_DATASOURCE_USERNAME) and keep the owner for Flyway "
                         + "(NEXORA_DB_MIGRATION_USER). See docs/operations/DATABASE_ACCESS.md §2.",
                        row[0], owner ? "owns (or inherits the owner of)" : "holds UPDATE on");
            } else {
                log.info("Database login '{}' is not the schema owner; security_audit_event is INSERT/SELECT only "
                         + "for it (grant layer in force)", row[0]);
            }
        } catch (RuntimeException e) {
            log.warn("Could not check the database login's privileges: {}", e.toString());
        }
    }
}
