package com.nexora.architecture;

import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.domain.JavaField;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.util.Locale;
import java.util.Set;
import java.util.TreeSet;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * What a module is allowed to publish, and what a client is never allowed to send.
 *
 * <p>{@code CONTRIBUTING.md} and {@code MODULE_BOUNDARIES.md} both name {@code ApiSurfaceArchTest} as the
 * mechanism behind two of their rules. It did not exist. This is it, plus the privilege-escalation rule
 * ({@code THREAT_MODEL.md} T-05) that {@code CONTRIBUTING.md} attributes to
 * {@code NoRoleInRequestPayloadArchTest} — folded in here rather than given a file of its own, because it is the
 * same question asked of the inbound direction.
 */
@DisplayName("api surface")
class ApiSurfaceArchTest {

    private static JavaClasses production;

    @BeforeAll
    static void importProductionClasses() {
        production = new ClassFileImporter()
                .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
                .importPackages("com.nexora");
    }

    private static boolean isEntity(JavaClass clazz) {
        return clazz.isAnnotatedWith("jakarta.persistence.Entity")
                || clazz.isAnnotatedWith("jakarta.persistence.MappedSuperclass");
    }

    @Nested
    @DisplayName("outbound: what a module publishes")
    class Outbound {

        /**
         * A JPA entity never appears in an {@code api} package's signatures.
         *
         * <p>Two distinct harms, and the second is the one people miss. An entity carries lazy associations, so a
         * caller holding one can navigate to rows it never authorized itself to read — a privacy hole reachable
         * through a getter. And an entity is mutable, so a caller can change another module's row and have it
         * flushed at the end of a transaction it did not open.
         */
        @Test
        @DisplayName("no JPA entity is exposed through an api package")
        void entitiesDoNotCrossTheApiBoundary() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getPackageName().contains(".api")) {
                    continue;
                }
                for (var method : clazz.getMethods()) {
                    if (isEntity(method.getRawReturnType())) {
                        violations.add("%s.%s() returns entity %s".formatted(
                                clazz.getSimpleName(), method.getName(),
                                method.getRawReturnType().getSimpleName()));
                    }
                    method.getRawParameterTypes().stream()
                            .filter(ApiSurfaceArchTest::isEntity)
                            .forEach(param -> violations.add("%s.%s() takes entity %s".formatted(
                                    clazz.getSimpleName(), method.getName(), param.getSimpleName())));
                }
                for (JavaField field : clazz.getFields()) {
                    if (isEntity(field.getRawType())) {
                        violations.add("%s.%s is entity %s".formatted(
                                clazz.getSimpleName(), field.getName(), field.getRawType().getSimpleName()));
                    }
                }
            }

            assertThat(violations)
                    .as("""
                        An entity crossing a module boundary carries lazy associations, so the caller can navigate \
                        to rows it never authorized itself to read — a privacy hole reachable through a getter — \
                        and it is mutable, so the caller can change another module's row. Publish a record.""")
                    .isEmpty();
        }

        /**
         * An {@code api} package holds contracts, not behaviour.
         *
         * <p>Records, interfaces, enums and annotations. A concrete class with logic in an {@code api} package is
         * a second implementation of something: the module's own copy is in {@code domain}, and the two drift.
         * {@code PostView}, {@code PageAccess} and {@code CreatorDashboard} are the shape this expects.
         */
        @Test
        @DisplayName("api packages contain only records, interfaces, enums and annotations")
        void apiPackagesHoldContractsOnly() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getPackageName().contains(".api") || clazz.isMemberClass()) {
                    continue;
                }
                boolean contract = clazz.isInterface()
                        || clazz.isEnum()
                        || clazz.isRecord()
                        || clazz.isAnnotation()
                        // A utility holder of constants: no instance state at all.
                        || clazz.getFields().stream().allMatch(f -> f.getModifiers().contains(
                                com.tngtech.archunit.core.domain.JavaModifier.STATIC));
                if (!contract) {
                    violations.add(clazz.getName());
                }
            }

            assertThat(violations)
                    .as("An `api` package is a contract, not an implementation. A concrete stateful class here is "
                        + "a second copy of something whose real version lives in `domain`.")
                    .isEmpty();
        }
    }

    @Nested
    @DisplayName("inbound: what a client may send")
    class Inbound {

        /**
         * Field names a request payload must never carry. {@code THREAT_MODEL.md} T-05.
         *
         * <p>The attack is mass assignment: a client adds {@code "role": "ADMIN"} to a profile-update body and a
         * binder that maps unknown fields onto an entity grants it. Naming the fields is a blunter control than
         * auditing every binder, and it is blunt in the right direction — there is no legitimate reason for a
         * request record to have a field called {@code role}, because a role is granted through a separate
         * permissioned, audited endpoint.
         *
         * <p>{@code verified} and {@code strikeCount} are here for the same reason: both are decisions the
         * platform makes about an account, and neither is something the account asserts about itself.
         */
        private static final Set<String> FORBIDDEN_REQUEST_FIELDS = Set.of(
                "role", "roles", "permission", "permissions", "authority", "authorities",
                "isstaff", "staff", "isadmin", "admin", "verified", "isverified",
                "strikecount", "strikes", "trustlevel", "banned", "isbanned", "suspended");

        @Test
        @DisplayName("no *Request type carries a field that would grant privilege")
        void requestPayloadsCannotGrantPrivilege() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getFullName().startsWith("com.nexora.")) {
                    continue;
                }
                String simple = clazz.getSimpleName();
                boolean inbound = simple.endsWith("Request") || simple.endsWith("Command")
                        || simple.endsWith("Payload");
                if (!inbound) {
                    continue;
                }
                for (JavaField field : clazz.getFields()) {
                    if (field.getModifiers().contains(
                            com.tngtech.archunit.core.domain.JavaModifier.STATIC)) {
                        continue;
                    }
                    String name = field.getName().toLowerCase(Locale.ROOT).replace("_", "");
                    if (FORBIDDEN_REQUEST_FIELDS.contains(name)) {
                        violations.add("%s.%s".formatted(clazz.getSimpleName(), field.getName()));
                    }
                }
            }

            assertThat(violations)
                    .as("""
                        THREAT_MODEL.md T-05, mass assignment. A client adding "role": "ADMIN" to a body it is \
                        allowed to send must not be able to grant itself anything. There is no legitimate reason \
                        for a request payload to carry these names — a role is granted through a separate \
                        permissioned and audited endpoint, and `verified` is a decision the platform makes about \
                        an account rather than one the account asserts about itself.

                        If the field is genuinely a filter rather than an assignment, name it for what it filters \
                        (`roleFilter`, `withRole`) so the distinction is visible at the call site too.""")
                    .isEmpty();
        }

        /**
         * A request type is a record, so it cannot be mutated after validation.
         *
         * <p>The order that matters is: bind, validate, then use. A mutable payload allows a fourth step between
         * the second and third, and the code that does it always looks harmless.
         */
        @Test
        @DisplayName("every *Request type is a record")
        void requestPayloadsAreRecords() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getFullName().startsWith("com.nexora.")
                        || !clazz.getSimpleName().endsWith("Request")
                        || clazz.isInterface() || clazz.isEnum()) {
                    continue;
                }
                if (!clazz.isRecord()) {
                    violations.add(clazz.getName());
                }
            }

            assertThat(violations)
                    .as("A mutable payload allows a step between `validate` and `use`, and the code that does it "
                        + "always looks harmless. Records make the sequence unrepresentable.")
                    .isEmpty();
        }
    }
}
