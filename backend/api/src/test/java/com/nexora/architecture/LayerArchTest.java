package com.nexora.architecture;

import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.util.Set;
import java.util.TreeSet;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The layering rule from {@code CONTRIBUTING.md}: {@code web} → {@code domain} → {@code infrastructure}.
 *
 * <p>{@code CONTRIBUTING.md} names this class as the mechanism that enforces "controllers never touch
 * repositories". It did not exist. This is it.
 *
 * <h2>Why the direction matters more than the tidiness</h2>
 * A controller that reads a repository directly skips the domain, and the domain is where the authorization
 * decision lives. Every privacy rule in this product is applied by a service — {@code PostService.project},
 * {@code PageAuthority.require}, {@code VisibilityEvaluator} — so a controller with a repository in hand can
 * return rows nobody authorized it to return, and it will look like ordinary code while doing it. That is not a
 * style violation; it is the shape every data leak in a layered application has.
 *
 * <p>The reverse direction matters for a duller reason: {@code infrastructure} reaching back into {@code web}
 * would make the persistence layer depend on the servlet API, which is what stops a module being testable
 * without a container.
 */
@DisplayName("layers")
class LayerArchTest {

    private static JavaClasses production;

    @BeforeAll
    static void importProductionClasses() {
        production = new ClassFileImporter()
                .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
                .importPackages("com.nexora");
    }

    /**
     * Layer violations that exist today, each with the reason it is still here.
     *
     * <p>A named, counted baseline rather than an empty assertion, for the reason
     * {@link ModuleBoundaryArchTest}'s own known-debt list records: asserting zero on a codebase that has three
     * violations fails immediately, and the realistic response is to delete the test. This list may shrink freely
     * and may not grow.
     */
    private static final Set<String> KNOWN_LAYER_DEBT = Set.of(
            /*
             * The local-filesystem upload receiver reads the ticket row to re-derive authorization.
             *
             * It genuinely is the shape this rule targets — a controller authorizing from a row it read itself.
             * Left as debt rather than fixed because the honest fix is a MediaService method that only this path
             * would ever call, and the class is doubly unreachable in production: the bean only exists when
             * `nexora.storage.provider=local`, and StartupSafetyValidator refuses to boot a production-like
             * environment with that setting. So the blast radius of the violation is a developer's laptop.
             */
            "com.nexora.media.web.LocalUploadController -> "
                    + "com.nexora.media.infrastructure.UploadTicketRepository",

            /*
             * The analytics read endpoints go straight to the metric store.
             *
             * The reason this is debt and not a shrug: the controller also holds the k-anonymity refusal
             * (MINIMUM_BUCKET_SIZE) and the 92-day range cap, and those are privacy policy sitting in a
             * transport class. They belong in a domain service, where a second caller would inherit them
             * instead of having to remember them. `analytics` has no domain read service at all today.
             */
            "com.nexora.analytics.web.AnalyticsController -> "
                    + "com.nexora.analytics.infrastructure.AnalyticsMetricStore");

    /** The layer a class sits in, or null when it is in none of them (e.g. {@code api}, {@code platform}). */
    private static String layerOf(String className) {
        for (String layer : Set.of("web", "domain", "infrastructure", "api")) {
            if (className.contains(".%s.".formatted(layer))) {
                return layer;
            }
        }
        return null;
    }

    @Nested
    @DisplayName("web")
    class WebLayer {

        /**
         * Controllers reach the domain, never the database.
         *
         * <p>Matched on the type rather than on the package, because a repository is a repository wherever it is
         * declared: {@code JpaRepository} subinterfaces, anything named {@code *Repository}, and {@code EntityManager}
         * or {@code JdbcTemplate} held directly.
         */
        @Test
        @DisplayName("never touches a repository, an EntityManager or a JdbcTemplate")
        void controllersDoNotTouchPersistence() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!"web".equals(layerOf(clazz.getFullName()))) {
                    continue;
                }
                for (JavaClass target : clazz.getDirectDependenciesFromSelf().stream()
                        .map(dependency -> dependency.getTargetClass())
                        .collect(java.util.stream.Collectors.toSet())) {
                    String name = target.getFullName();
                    boolean persistence = name.endsWith("Repository")
                            || name.equals("jakarta.persistence.EntityManager")
                            || name.startsWith("org.springframework.jdbc.core.JdbcTemplate")
                            || name.startsWith("org.springframework.jdbc.core.namedparam");
                    if (persistence) {
                        violations.add("%s -> %s".formatted(clazz.getName(), target.getName()));
                    }
                }
            }

            violations.removeAll(KNOWN_LAYER_DEBT);

            assertThat(violations)
                    .as("""
                        A controller with a repository in hand skips the domain, and the domain is where the \
                        authorization decision lives. Every privacy rule in this product is applied by a service, \
                        so this is the shape a data leak takes rather than a style preference. Call the service.""")
                    .isEmpty();
        }

        @Test
        @DisplayName("never reaches into another layer's infrastructure package")
        void webDoesNotReachInfrastructure() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!"web".equals(layerOf(clazz.getFullName()))) {
                    continue;
                }
                clazz.getDirectDependenciesFromSelf().stream()
                        .map(dependency -> dependency.getTargetClass().getFullName())
                        .filter(name -> name.startsWith("com.nexora."))
                        .filter(name -> "infrastructure".equals(layerOf(name)))
                        .forEach(name -> violations.add("%s -> %s".formatted(clazz.getName(), name)));
            }

            violations.removeAll(KNOWN_LAYER_DEBT);

            assertThat(violations)
                    .as("`web` depends on `domain`, and `domain` depends on `infrastructure`. A controller that "
                        + "reaches infrastructure directly has skipped the layer that decides what it may return. "
                        + "Do not add to KNOWN_LAYER_DEBT — it is a record of debt being paid down.")
                    .isEmpty();
        }
    }

    @Nested
    @DisplayName("infrastructure")
    class InfrastructureLayer {

        @Test
        @DisplayName("never depends on web, so persistence needs no servlet container to test")
        void infrastructureDoesNotDependOnWeb() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!"infrastructure".equals(layerOf(clazz.getFullName()))) {
                    continue;
                }
                clazz.getDirectDependenciesFromSelf().stream()
                        .map(dependency -> dependency.getTargetClass().getFullName())
                        .filter(name -> name.startsWith("com.nexora."))
                        .filter(name -> "web".equals(layerOf(name)))
                        .forEach(name -> violations.add("%s -> %s".formatted(clazz.getName(), name)));
            }

            assertThat(violations)
                    .as("An inverted dependency here couples persistence to the servlet API, which is what stops "
                        + "a module being testable without a container.")
                    .isEmpty();
        }

        /**
         * A repository is an interface, and its implementation is Spring Data's.
         *
         * <p>Not pedantry: a hand-written repository class is where a second copy of a query appears, and the
         * queries in this codebase carry the visibility predicates. {@code PostRepository}'s partial-index
         * predicates are load-bearing, and a hand-rolled sibling would not have them.
         */
        @Test
        @DisplayName("every *Repository is an interface")
        void repositoriesAreInterfaces() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getFullName().startsWith("com.nexora.")
                        || !clazz.getSimpleName().endsWith("Repository")) {
                    continue;
                }
                if (!clazz.isInterface() && !clazz.getModifiers().contains(
                        com.tngtech.archunit.core.domain.JavaModifier.ABSTRACT)) {
                    violations.add(clazz.getName());
                }
            }

            assertThat(violations)
                    .as("A concrete repository class is where a second copy of a query appears, and the queries "
                        + "here carry the visibility predicates the partial indexes were built for.")
                    .isEmpty();
        }
    }

    @Nested
    @DisplayName("domain")
    class DomainLayer {

        /**
         * The domain does not import the servlet API.
         *
         * <p>{@code NexoraPrincipal} is passed in as a parameter; a service that read the request itself would be
         * a service that cannot be called from the outbox drain, a scheduled worker, or a test — and all three
         * call into the domain in this codebase.
         */
        @Test
        @DisplayName("never imports the servlet API or Spring MVC")
        void domainIsTransportAgnostic() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!"domain".equals(layerOf(clazz.getFullName()))) {
                    continue;
                }
                clazz.getDirectDependenciesFromSelf().stream()
                        .map(dependency -> dependency.getTargetClass().getFullName())
                        .filter(name -> name.startsWith("jakarta.servlet.")
                                || name.startsWith("org.springframework.web.")
                                || name.startsWith("org.springframework.http.server."))
                        .forEach(name -> violations.add("%s -> %s".formatted(clazz.getName(), name)));
            }

            assertThat(violations)
                    .as("""
                        A domain service that reads the request cannot be called from the outbox drain, a \
                        scheduled worker, or a test — and all three call into the domain here. Take what you \
                        need as a parameter; NexoraPrincipal is already passed that way everywhere else.""")
                    .isEmpty();
        }
    }
}
