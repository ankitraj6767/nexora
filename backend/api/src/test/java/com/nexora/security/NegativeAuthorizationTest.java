package com.nexora.security;

import com.nexora.identity.api.RolePermissions;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.platform.id.Uuid7;
import com.nexora.platform.security.AuthorizationInterceptor;
import com.nexora.platform.security.CurrentPrincipal;
import com.nexora.platform.security.FrameworkOwnedHandlers;
import com.nexora.platform.security.NexoraPrincipal;
import com.nexora.platform.security.Permission;
import com.nexora.platform.security.PermitAnonymous;
import com.nexora.platform.security.RequiresGuard;
import com.nexora.platform.security.RequiresPermission;
import com.nexora.platform.security.Role;
import com.nexora.platform.web.RequestContext;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.BeanFactory;
import org.springframework.beans.factory.config.BeanDefinition;
import org.springframework.beans.factory.support.DefaultListableBeanFactory;
import org.springframework.beans.factory.support.RootBeanDefinition;
import org.springframework.context.annotation.ClassPathScanningCandidateComponentProvider;
import org.springframework.core.MethodIntrospector;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.core.type.filter.AnnotationTypeFilter;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.HandlerMethod;

import java.lang.annotation.Annotation;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.security.CodeSource;
import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Negative authorization suite: the "who must be refused" half of {@code docs/security/RBAC_MATRIX.md}, asserted
 * for <em>every</em> handler rather than for the routes somebody remembered to write a test for.
 *
 * <p>No Spring context and no database. The route inventory is built reflectively — every
 * {@link RestController} under {@code com.nexora} on the production classpath, and every method on it that
 * carries a (merged) {@link RequestMapping} — and each handler is then driven through the real
 * {@link AuthorizationInterceptor} exactly as {@code StaffAccountRoutePermissionTest} does it: a
 * {@link HandlerMethod}, a principal in {@link CurrentPrincipal}, and {@code preHandle}.
 *
 * <p>Controllers are never instantiated. The {@link HandlerMethod} is built from a bean <em>definition</em>, so
 * the interceptor sees the true bean type (class-level declarations included) without any collaborator being
 * constructed. The interceptor's own {@link BeanFactory} is a mock: every refusal asserted here happens before
 * the guard stage, so no guard is ever looked up — and if one were, the mock would return {@code null} and the
 * test would fail loudly rather than pass.
 *
 * <p>What this deliberately does not cover: ABAC outcomes ({@link RequiresGuard}), step-up, justification and
 * account-state carve-outs. Those have their own tests; this suite is the floor under them.
 */
@DisplayName("negative authorization: every handler refuses the callers the matrix refuses")
class NegativeAuthorizationTest {

    /** A floor under the inventory so an empty or broken scan cannot pass every assertion vacuously. */
    private static final int MINIMUM_EXPECTED_HANDLERS = 100;

    /** The product roles. None of them may ever hold a staff-only permission. */
    private static final List<Role> PRODUCT_ROLES = List.of(Role.USER, Role.CREATOR, Role.BUSINESS);

    /** Staff-only by namespace. */
    private static final List<String> STAFF_ONLY_PREFIXES = List.of("admin:", "moderation:", "audit:");

    /** Staff-only by name: the write halves of the flags and config domains (their reads are staff-only too). */
    private static final Set<String> STAFF_ONLY_EXACT = Set.of(
            Permission.FLAGS_WRITE, Permission.FLAGS_TARGETING_WRITE, Permission.FLAGS_KILLSWITCH_WRITE,
            Permission.CONFIG_WRITE, Permission.CONFIG_RATELIMIT_WRITE);

    /**
     * Permissions inside a staff-only namespace that the matrix deliberately grants to product roles.
     *
     * <p>Exactly one: {@code audit:log:read:own-actions} is "read your own audit trail" — RBAC_MATRIX.md §4 grants
     * it to every role but SERVICE_ACCOUNT, API_SPEC serves it at {@code GET /users/me/audit}, and
     * MODERATION_SYSTEM.md names it as the user self-access right. It is scoped by {@code IsSelf}, so it confers
     * no staff power. Listed by name so the exemption is visible and cannot widen silently.
     */
    private static final Set<String> DOCUMENTED_PRODUCT_EXCEPTIONS = Set.of(Permission.AUDIT_LOG_READ_OWN_ACTIONS);

    private final AuthorizationInterceptor interceptor = new AuthorizationInterceptor(
            Mockito.mock(BeanFactory.class), Clock.systemUTC(), new SimpleMeterRegistry());

    @AfterEach
    void clear() {
        CurrentPrincipal.clear();
    }

    // ------------------------------------------------------------------ inventory

    /** One handler method, with the declarations the interceptor will see (method first, then class). */
    record Route(Class<?> controller, Method method, String httpMethod, String path,
                 PermitAnonymous permitAnonymous, RequiresPermission requiresPermission,
                 RequiresGuard requiresGuard) {

        String describe() {
            return "%s %s -> %s.%s".formatted(httpMethod, path, controller.getSimpleName(), method.getName());
        }
    }

    /** Built once; the scan is the expensive part and the inventory is immutable. */
    private static final class Inventory {
        private static final List<Route> ROUTES = scan();
    }

    private static List<Route> routes() {
        return Inventory.ROUTES;
    }

    private static List<Route> scan() {
        ClassPathScanningCandidateComponentProvider scanner = new ClassPathScanningCandidateComponentProvider(false);
        scanner.addIncludeFilter(new AnnotationTypeFilter(RestController.class));

        List<Route> routes = new ArrayList<>();
        for (BeanDefinition candidate : scanner.findCandidateComponents("com.nexora")) {
            Class<?> type = load(candidate.getBeanClassName());
            if (isTestClass(type) || FrameworkOwnedHandlers.isFrameworkOwned(type)) {
                continue;
            }
            RequestMapping classMapping = AnnotatedElementUtils.findMergedAnnotation(type, RequestMapping.class);
            String prefix = classMapping == null || classMapping.path().length == 0 ? "" : classMapping.path()[0];

            Map<Method, RequestMapping> handlers = MethodIntrospector.selectMethods(type,
                    (MethodIntrospector.MetadataLookup<RequestMapping>) method ->
                            AnnotatedElementUtils.findMergedAnnotation(method, RequestMapping.class));
            for (Map.Entry<Method, RequestMapping> entry : handlers.entrySet()) {
                Method method = entry.getKey();
                RequestMapping mapping = entry.getValue();
                String httpMethod = mapping.method().length == 0 ? "GET" : mapping.method()[0].name();
                String path = prefix + (mapping.path().length == 0 ? "" : mapping.path()[0]);
                routes.add(new Route(type, method, httpMethod, path,
                        merged(method, type, PermitAnonymous.class),
                        merged(method, type, RequiresPermission.class),
                        merged(method, type, RequiresGuard.class)));
            }
        }
        routes.sort(Comparator.comparing(Route::describe));
        return List.copyOf(routes);
    }

    private static Class<?> load(String name) {
        try {
            return Class.forName(name, false, NegativeAuthorizationTest.class.getClassLoader());
        } catch (ClassNotFoundException e) {
            throw new IllegalStateException("Scanned a class that cannot be loaded: " + name, e);
        }
    }

    /** Test fixtures may declare controllers of their own; they are not the production surface. */
    private static boolean isTestClass(Class<?> type) {
        CodeSource source = type.getProtectionDomain().getCodeSource();
        return source != null && source.getLocation() != null
                && source.getLocation().toString().contains("/test-classes/");
    }

    /** Same resolution order as the interceptor and EndpointAuthorizationCoverage: method, then class. */
    private static <A extends Annotation> A merged(Method method, Class<?> type, Class<A> annotation) {
        A onMethod = AnnotatedElementUtils.findMergedAnnotation(method, annotation);
        return onMethod != null ? onMethod : AnnotatedElementUtils.findMergedAnnotation(type, annotation);
    }

    // ------------------------------------------------------------------ driving the real interceptor

    private static NexoraPrincipal productPrincipal(Role role) {
        Set<Role> roles = role == Role.USER ? Set.of(Role.USER) : Set.of(Role.USER, role);
        // A healthy, recently stepped-up adult account: nothing about it except its permissions may cause a refusal.
        return new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(), roles, RolePermissions.expand(roles),
                NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), Instant.now(), null, "en", "IN");
    }

    private static HandlerMethod handlerFor(Route route) {
        // A definition, not an instance: getType() resolves the bean class without constructing a controller.
        DefaultListableBeanFactory factory = new DefaultListableBeanFactory();
        String beanName = route.controller().getName();
        factory.registerBeanDefinition(beanName, new RootBeanDefinition(route.controller()));
        return new HandlerMethod(beanName, factory, route.method());
    }

    /** The error code the interceptor refused with, "ALLOWED" if it let the call through, or the unexpected type. */
    private String outcome(NexoraPrincipal principal, Route route) {
        if (principal == null) {
            CurrentPrincipal.clear();
        } else {
            CurrentPrincipal.set(principal);
        }
        MockHttpServletRequest request = new MockHttpServletRequest(route.httpMethod(), route.path());
        request.addHeader(RequestContext.HEADER_JUSTIFICATION, "A justification comfortably over the minimum");
        try {
            boolean proceed = interceptor.preHandle(request, new MockHttpServletResponse(), handlerFor(route));
            return proceed ? "ALLOWED" : "HALTED";
        } catch (NexoraException e) {
            return e.code().name();
        } catch (RuntimeException e) {
            return e.getClass().getSimpleName() + ": " + e.getMessage();
        } finally {
            CurrentPrincipal.clear();
        }
    }

    private static boolean holds(NexoraPrincipal principal, RequiresPermission declaration) {
        String[] required = declaration.value();
        return declaration.mode() == RequiresPermission.Mode.ANY
                ? principal.hasAnyPermission(required)
                : Arrays.stream(required).allMatch(principal::hasPermission);
    }

    private static String report(String headline, List<String> violations) {
        return headline + " (" + violations.size() + "):\n  - " + String.join("\n  - ", violations);
    }

    // ------------------------------------------------------------------ (a) declarations

    @Nested
    @DisplayName("(a) every handler declares its authorization")
    class Declarations {

        @Test
        @DisplayName("the inventory is real: the scan found the production surface")
        void inventoryIsNotEmpty() {
            assertThat(routes()).hasSizeGreaterThanOrEqualTo(MINIMUM_EXPECTED_HANDLERS);
            assertThat(routes()).extracting(Route::controller).map(Class::getName)
                    .allMatch(name -> name.startsWith("com.nexora."));

            // One line in the CI log that says what was covered, so a shrinking surface is visible before it
            // reaches the floor above.
            long controllers = routes().stream().map(Route::controller).distinct().count();
            long anonymous = routes().stream().filter(route -> route.permitAnonymous() != null).count();
            NexoraPrincipal user = productPrincipal(Role.USER);
            long userLacks = routes().stream()
                    .filter(route -> route.requiresPermission() != null && !holds(user, route.requiresPermission()))
                    .count();
            System.out.printf("NegativeAuthorizationTest inventory: %d handlers on %d controllers; "
                            + "%d @PermitAnonymous, %d authenticated, %d requiring a permission USER lacks%n",
                    routes().size(), controllers, anonymous, routes().size() - anonymous, userLacks);
        }

        @Test
        @DisplayName("every handler has @RequiresPermission or @PermitAnonymous")
        void everyHandlerHasPermissionOrAnonymous() {
            List<String> violations = routes().stream()
                    .filter(route -> route.requiresPermission() == null && route.permitAnonymous() == null)
                    .map(route -> route.describe() + (route.requiresGuard() != null ? "  [guard-only]" : ""))
                    .toList();
            assertThat(violations)
                    .as(report("handlers with neither @RequiresPermission nor @PermitAnonymous", violations))
                    .isEmpty();
        }

        @Test
        @DisplayName("no handler declares both, and no @RequiresPermission is empty")
        void declarationsAreWellFormed() {
            List<String> violations = new ArrayList<>();
            for (Route route : routes()) {
                if (route.requiresPermission() != null && route.permitAnonymous() != null) {
                    violations.add(route.describe() + "  [both @PermitAnonymous and @RequiresPermission]");
                }
                if (route.requiresPermission() != null && route.requiresPermission().value().length == 0) {
                    // Mode.ALL over an empty array is vacuously true: any signed-in account passes.
                    violations.add(route.describe() + "  [@RequiresPermission with no permissions]");
                }
                if (route.permitAnonymous() != null && route.permitAnonymous().reason().isBlank()) {
                    violations.add(route.describe() + "  [@PermitAnonymous without a reason]");
                }
            }
            assertThat(violations).as(report("malformed declarations", violations)).isEmpty();
        }
    }

    // ------------------------------------------------------------------ (b) product roles lacking the permission

    @Nested
    @DisplayName("(b) a product principal lacking the permission is refused FORBIDDEN by the real interceptor")
    class LackingPermission {

        private List<String> violationsFor(Role role) {
            NexoraPrincipal principal = productPrincipal(role);
            List<String> violations = new ArrayList<>();
            int exercised = 0;
            for (Route route : routes()) {
                if (route.requiresPermission() == null || route.permitAnonymous() != null
                        || holds(principal, route.requiresPermission())) {
                    continue;
                }
                exercised++;
                String outcome = outcome(principal, route);
                if (!ErrorCode.FORBIDDEN.name().equals(outcome)) {
                    violations.add("%s  requires %s (%s)  -> %s".formatted(route.describe(),
                            Arrays.toString(route.requiresPermission().value()),
                            route.requiresPermission().mode(), outcome));
                }
            }
            // Every staff route is one a product role lacks, so there must be plenty to exercise.
            assertThat(exercised).as(role + " exercised no refusals — the inventory is wrong").isPositive();
            return violations;
        }

        @Test
        @DisplayName("USER")
        void user() {
            List<String> violations = violationsFor(Role.USER);
            assertThat(violations).as(report("USER was not refused FORBIDDEN", violations)).isEmpty();
        }

        @Test
        @DisplayName("CREATOR and BUSINESS")
        void creatorAndBusiness() {
            List<String> violations = new ArrayList<>();
            for (Role role : List.of(Role.CREATOR, Role.BUSINESS)) {
                violationsFor(role).forEach(violation -> violations.add(role + ": " + violation));
            }
            assertThat(violations).as(report("CREATOR/BUSINESS was not refused FORBIDDEN", violations)).isEmpty();
        }

        @Test
        @DisplayName("control: USER is let through a route it does hold, so a refusal above means something")
        void userPassesWhatItHolds() {
            NexoraPrincipal principal = productPrincipal(Role.USER);
            Route held = routes().stream()
                    .filter(route -> route.requiresPermission() != null && route.requiresGuard() == null
                            && route.permitAnonymous() == null
                            && route.requiresPermission().stepUpMinutes() == 0
                            && holds(principal, route.requiresPermission()))
                    .findFirst()
                    .orElseThrow(() -> new AssertionError("no guard-free route a USER holds"));
            assertThat(outcome(principal, held)).as(held.describe()).isEqualTo("ALLOWED");
        }
    }

    // ------------------------------------------------------------------ (c) anonymous

    @Nested
    @DisplayName("(c) an anonymous caller is refused UNAUTHENTICATED on every non-anonymous handler")
    class Anonymous {

        @Test
        @DisplayName("every handler without @PermitAnonymous answers 401 to nobody")
        void anonymousRefused() {
            List<String> violations = new ArrayList<>();
            for (Route route : routes()) {
                if (route.permitAnonymous() != null) {
                    continue;
                }
                String outcome = outcome(null, route);
                if (!ErrorCode.UNAUTHENTICATED.name().equals(outcome)) {
                    violations.add(route.describe() + "  -> " + outcome);
                }
            }
            assertThat(violations).as(report("anonymous was not refused UNAUTHENTICATED", violations)).isEmpty();
        }

        @Test
        @DisplayName("control: an anonymous caller is let through a @PermitAnonymous handler")
        void anonymousPassesPublicRoutes() {
            Route open = routes().stream().filter(route -> route.permitAnonymous() != null).findFirst()
                    .orElseThrow(() -> new AssertionError("no @PermitAnonymous handler found"));
            assertThat(outcome(null, open)).as(open.describe()).isEqualTo("ALLOWED");
        }
    }

    // ------------------------------------------------------------------ (d) staff-only permissions

    @Nested
    @DisplayName("(d) staff-only permissions are never granted to a product role")
    class StaffOnly {

        private static Set<String> catalogue() {
            Set<String> all = new TreeSet<>();
            for (Field field : Permission.class.getFields()) {
                if (Modifier.isStatic(field.getModifiers()) && field.getType() == String.class) {
                    try {
                        all.add((String) field.get(null));
                    } catch (IllegalAccessException e) {
                        throw new IllegalStateException(e);
                    }
                }
            }
            return all;
        }

        private static Set<String> staffOnly() {
            return catalogue().stream()
                    .filter(p -> STAFF_ONLY_PREFIXES.stream().anyMatch(p::startsWith) || STAFF_ONLY_EXACT.contains(p))
                    .filter(p -> !DOCUMENTED_PRODUCT_EXCEPTIONS.contains(p))
                    .collect(Collectors.toCollection(TreeSet::new));
        }

        @Test
        @DisplayName("the staff-only set is populated from the catalogue")
        void staffOnlySetIsReal() {
            assertThat(staffOnly())
                    .contains(Permission.ADMIN_STAFF_CREATE, Permission.MODERATION_USER_BAN,
                            Permission.AUDIT_LOG_READ, Permission.FLAGS_WRITE, Permission.CONFIG_WRITE)
                    .containsAll(STAFF_ONLY_EXACT);
            // The exemption list names real permissions, so a rename cannot leave a stale hole behind.
            assertThat(catalogue()).containsAll(DOCUMENTED_PRODUCT_EXCEPTIONS);
        }

        @Test
        @DisplayName("USER, CREATOR, BUSINESS and their union hold none of them, wildcards included")
        void productRolesHoldNoStaffPermission() {
            Set<String> staffOnly = staffOnly();
            List<String> violations = new ArrayList<>();
            for (Role role : PRODUCT_ROLES) {
                RolePermissions.forRole(role).stream().filter(staffOnly::contains).sorted()
                        .forEach(p -> violations.add(role + " is granted " + p));
            }
            NexoraPrincipal union = new NexoraPrincipal(Uuid7.generate(), Uuid7.generate(),
                    Set.copyOf(PRODUCT_ROLES), RolePermissions.expand(Set.copyOf(PRODUCT_ROLES)),
                    NexoraPrincipal.AccountState.ACTIVE, NexoraPrincipal.TrustLevel.T1,
                    NexoraPrincipal.AgeBand.ADULT_18_PLUS, Set.of("pwd"), Instant.now(), null, "en", "IN");
            staffOnly.stream().filter(union::hasPermission).sorted()
                    .forEach(p -> violations.add("USER+CREATOR+BUSINESS resolves " + p));
            assertThat(violations).as(report("staff-only permissions reachable by a product role", violations))
                    .isEmpty();
        }
    }
}
