package com.nexora.architecture;

import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.domain.JavaField;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

import java.util.Locale;
import java.util.Map;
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
        production = ProductionClasses.get();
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

        /**
         * The three payloads whose entire purpose is to name a role, with the reason each is sanctioned.
         *
         * <h2>Why an exemption is needed rather than a rename</h2>
         * The rule above justifies itself with "a role is granted through a separate permissioned, audited
         * endpoint" — and these are those endpoints. Taken literally the rule forbids the very field the
         * sanctioned path has to carry, which made it self-contradicting: it could only be satisfied by having
         * no way to grant a role at all, or by renaming the field to something that hides what it does.
         *
         * <p>Renaming is the worse option and the test's own advice says so for the opposite case: "name it for
         * what it filters, so the distinction is visible at the call site". Here the field is an assignment, it
         * is meant to look like one, and calling it {@code roleFilter} would be a lie told to a linter.
         *
         * <p>Listed as {@code Type.field} individually, so a fourth payload acquiring a role field is still a
         * build failure. What makes that safe rather than a hole is the mass-assignment property these three
         * share and which {@link #allowedPrivilegeFieldsAreEnumTyped()} pins: the field is a <b>typed enum</b>,
         * so the binder can only produce a declared constant and the value cannot be carried into a different
         * entity's string column by a careless mapper. A {@code String role} would be the actual T-05 shape,
         * and downgrading any of these to one re-breaks the build.
         */
        private static final Map<String, String> ALLOWED_PRIVILEGE_FIELDS = Map.of(
                // The sanctioned staff grant. Gated by admin:role:grant, step-up protected, justification
                // required, and subject to the grant ceiling and self-grant refusal in StaffRoleService.
                "GrantRequest.role",
                "the staff role-grant endpoint the rest of this rule defers to",
                // Page roles are scoped to one page and confer nothing platform-wide.
                "AssignRoleRequest.role",
                "assigning a role within a single page, gated by that page's admin permission",
                // Community roles are scoped to one community; the role ladder is enforced server-side.
                "RoleRequest.role",
                "changing a member's role within a single community, gated by community moderation",
                // The staff trust override. Gated by security:trust-level:override, time-boxed (≤ 90 days),
                // refused on one's own account, and audited with before/after in AccountRiskService.
                "TrustOverrideRequest.trustLevel",
                "the audited, expiring staff trust-level override",
                // A two-person role-grant request. Creating it grants nothing: a second, different approver must
                // approve, and the grant ceiling is applied to both people (ApprovalService).
                "RoleGrantApprovalRequest.role",
                "requesting a two-person-approved staff role grant",
                // A staff invitation. Creating it grants nothing: the invitee must accept with a verified matching
                // email and the role's factor, the inviter's ceiling is re-checked at acceptance, and two-person
                // roles still go through approval (StaffAccountService). Gated by admin:staff:create, step-up.
                "InvitationRequest.role",
                "inviting an email address to a staff role, granted only on the invitee's own acceptance");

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
                    String qualified = "%s.%s".formatted(simple, field.getName());
                    if (ALLOWED_PRIVILEGE_FIELDS.containsKey(qualified)) {
                        continue;
                    }
                    if (FORBIDDEN_REQUEST_FIELDS.contains(name)) {
                        violations.add(qualified);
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
                        (`roleFilter`, `withRole`) so the distinction is visible at the call site too.

                        If the endpoint's whole purpose is to assign that privilege, add it to \
                        ALLOWED_PRIVILEGE_FIELDS with a reason — and note that an allowed field must be a typed \
                        enum, not a String.""")
                    .isEmpty();
        }

        /**
         * What makes {@link #ALLOWED_PRIVILEGE_FIELDS} narrow rather than a hole.
         *
         * <p>The exemption is safe only because each field is a typed enum: the binder rejects anything that is
         * not a declared constant, so the value cannot be an arbitrary string and cannot be copied into some
         * other entity's text column by a permissive mapper. A {@code String role} is the actual T-05 shape, and
         * downgrading any exempted field to one — which is a one-word change that looks like a simplification —
         * fails here.
         *
         * <p>It also fails when an entry names something that no longer exists, so the list cannot quietly rot
         * into a suppression for a payload that was deleted or renamed.
         */
        @Test
        @DisplayName("every sanctioned privilege field is a typed enum that still exists")
        void allowedPrivilegeFieldsAreEnumTyped() {
            Set<String> problems = new TreeSet<>();
            Set<String> found = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getFullName().startsWith("com.nexora.")) {
                    continue;
                }
                for (JavaField field : clazz.getFields()) {
                    String qualified = "%s.%s".formatted(clazz.getSimpleName(), field.getName());
                    if (!ALLOWED_PRIVILEGE_FIELDS.containsKey(qualified)) {
                        continue;
                    }
                    found.add(qualified);
                    if (!field.getRawType().isEnum()) {
                        problems.add("%s is %s; a sanctioned privilege field must be a typed enum so the "
                                + "binder can only produce a declared constant".formatted(
                                qualified, field.getRawType().getSimpleName()));
                    }
                }
            }

            assertThat(problems).as("ALLOWED_PRIVILEGE_FIELDS is only narrow while every entry is enum-typed")
                    .isEmpty();
            assertThat(found)
                    .as("an entry naming a field that no longer exists is a suppression nobody is checking")
                    .containsExactlyInAnyOrderElementsOf(ALLOWED_PRIVILEGE_FIELDS.keySet());
        }

        /**
         * A request type is a record, so it cannot be mutated after validation.
         *
         * <p>The order that matters is: bind, validate, then use. A mutable payload allows a fourth step between
         * the second and third, and the code that does it always looks harmless.
         */
        @Test
        @DisplayName("every *Request payload is a record")
        void requestPayloadsAreRecords() {
            Set<String> violations = new TreeSet<>();

            for (JavaClass clazz : production) {
                if (!clazz.getFullName().startsWith("com.nexora.")
                        || !clazz.getSimpleName().endsWith("Request")
                        || clazz.isInterface() || clazz.isEnum()) {
                    continue;
                }
                // A servlet request is not a request payload, and the name suffix cannot tell them apart.
                // `IdempotencyBuffering$BufferedBodyRequest` is an HttpServletRequestWrapper: it exists because
                // an idempotency fingerprint needs the body before argument resolution, so it must re-serve an
                // already-consumed InputStream. It is required by its supertype to be a class, cannot be a
                // record, and carries no client-supplied fields to mutate — so the property this rule protects
                // does not apply to it. Excluded by what it is rather than by name, so a genuinely mutable
                // payload cannot hide here by extending something.
                if (isServletRequest(clazz)) {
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

        /**
         * Whether the class is part of the servlet request hierarchy rather than a bound payload.
         *
         * <p>Walks the supertype chain by name rather than using {@code isAssignableTo}, because the servlet API
         * is on the test classpath only transitively and an unresolved type would silently answer false — which
         * would make the exclusion above inert without failing anything.
         */
        private static boolean isServletRequest(JavaClass clazz) {
            for (JavaClass current = clazz; current != null;
                 current = current.getRawSuperclass().orElse(null)) {
                String name = current.getFullName();
                if (name.startsWith("jakarta.servlet.") || name.startsWith("javax.servlet.")) {
                    return true;
                }
            }
            return clazz.getAllRawInterfaces().stream()
                    .anyMatch(i -> i.getFullName().startsWith("jakarta.servlet.")
                            || i.getFullName().startsWith("javax.servlet."));
        }
    }
}
