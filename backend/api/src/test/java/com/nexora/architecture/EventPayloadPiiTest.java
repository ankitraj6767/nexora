package com.nexora.architecture;

import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.domain.JavaField;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * No personal data in a domain event payload.
 *
 * <p>{@code DomainEvent}'s own javadoc states this rule and several documents attribute it to
 * {@code EventPayloadPiiTest}, which "fails the build on PII-shaped field names". It did not exist. This is it.
 *
 * <h2>Why an event payload is the worst place to put personal data</h2>
 * An event is not a message that is delivered and forgotten. In this architecture it is a row in
 * {@code platform_outbox_event}, serialised as {@code jsonb}, and it:
 *
 * <ul>
 *   <li><b>persists</b> — the outbox keeps published rows for replay and for debugging, so the payload outlives
 *       the request by design;</li>
 *   <li><b>is copied on failure</b> — a handler that throws five times sends the row to a dead-letter table
 *       nobody has a retention policy for;</li>
 *   <li><b>is logged</b> — the drain worker logs event ids and types, and every debugging session that has ever
 *       gone badly has ended with somebody adding the payload to a log line;</li>
 *   <li><b>survives erasure</b> — and this is the one that matters legally. The deletion saga erases
 *       {@code identity_*}, {@code profiles_*} and the rest by user id. An email address sitting inside a
 *       {@code jsonb} payload is not erased by any of it, so a "deleted" account leaves its address in the
 *       outbox. That is a GDPR Article 17 failure that no amount of careful table-by-table erasure fixes.</li>
 * </ul>
 *
 * <p>Hence the rule: identifiers only. A user id is a reference that resolves to nothing once the account is
 * erased, which is exactly the property wanted. A consumer that needs the address loads it and re-authorizes.
 */
@DisplayName("event payloads carry no personal data")
class EventPayloadPiiTest {

    private static JavaClasses production;

    @BeforeAll
    static void importProductionClasses() {
        production = new ClassFileImporter()
                .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
                .importPackages("com.nexora");
    }

    /**
     * Field-name fragments that indicate personal data, mapped to what to carry instead.
     *
     * <p>Name-shaped rather than type-shaped, because every one of these is a {@code String} and the type says
     * nothing. A name-based rule has false positives — which is why the exact allow-list below exists — and it
     * catches the case that matters: somebody adding {@code String email} to an event because the consumer
     * happened to need it.
     */
    private static final Map<String, String> FORBIDDEN = Map.ofEntries(
            Map.entry("email", "carry the user id; the consumer loads the address and re-authorizes"),
            Map.entry("phone", "carry the user id"),
            Map.entry("msisdn", "carry the user id"),
            Map.entry("password", "never carry this anywhere, in any form"),
            Map.entry("passwordhash", "never carry this anywhere, in any form"),
            Map.entry("secret", "never carry a secret in a payload that persists"),
            Map.entry("token", "carry a reference; a token in the outbox is a credential at rest"),
            Map.entry("ip", "carry nothing; an IP is personal data under GDPR"),
            Map.entry("ipaddress", "carry nothing; an IP is personal data under GDPR"),
            Map.entry("useragent", "carry nothing; it is a fingerprint"),
            Map.entry("displayname", "carry the user id; a display name is mutable and is a projection"),
            Map.entry("handle", "carry the user id; a handle is mutable, so the payload would go stale"),
            Map.entry("fullname", "carry the user id"),
            Map.entry("firstname", "carry the user id"),
            Map.entry("lastname", "carry the user id"),
            Map.entry("dateofbirth", "carry the age band if a decision needs it, never the date"),
            Map.entry("birthdate", "carry the age band if a decision needs it, never the date"),
            Map.entry("address", "carry nothing"),
            Map.entry("latitude", "carry nothing; a precise location is special-category-adjacent"),
            Map.entry("longitude", "carry nothing"),
            Map.entry("body", "carry the aggregate id; a body is mutable and is where user content leaks"),
            Map.entry("content", "carry the aggregate id"),
            Map.entry("caption", "carry the aggregate id"),
            Map.entry("messagetext", "carry the aggregate id"));

    /**
     * Names that contain a forbidden fragment and are nonetheless fine.
     *
     * <p>Each is here because the fragment match is coincidental, and each is listed individually rather than
     * suppressed by a pattern so that a genuinely new field cannot hide behind a rule somebody wrote once.
     */
    private static final Set<String> ALLOWED = Set.of(
            // `participantIds`/`recipientIds` contain "ip". Identifiers, which is what the rule asks for.
            "participantids", "recipientids", "recipientid", "participantid",
            // "ip" again, inside "description" — and this is a community's own public description changing,
            // which is not personal data and is the fact the event exists to report.
            "descriptionchanged",
            // `membershipId`, `relationshipId`: "ip" inside "ship".
            "membershipid", "relationshipid", "membershipids",
            // A content *label* is a moderation decision, not user content.
            "contentlabel", "labeltype",
            // `bodyLength` is a number, and it is the one thing about a body that is safe to carry: it lets a
            // consumer decide whether to bother without ever seeing the text.
            "bodylength",
            // `addresseeId` contains "address". It is the UUID of the person a friend request was sent to —
            // the identifier the rule asks for, and the only way a consumer can address a notification to
            // them. The fragment rule cannot tell "addressee" from "address" because it matches substrings,
            // and the two words mean opposite things here: one is the person, the other is where they live.
            "addresseeid");

    @Test
    @DisplayName("no DomainEvent record has a PII-shaped component")
    void domainEventsCarryIdentifiersOnly() {
        Set<String> violations = new TreeSet<>();
        int eventsChecked = 0;

        for (JavaClass clazz : production) {
            boolean isEvent = clazz.getAllRawInterfaces().stream()
                    .anyMatch(i -> "com.nexora.platform.event.DomainEvent".equals(i.getFullName()));
            if (!isEvent) {
                continue;
            }
            eventsChecked++;

            for (JavaField field : clazz.getFields()) {
                if (field.getModifiers().contains(com.tngtech.archunit.core.domain.JavaModifier.STATIC)) {
                    continue;
                }
                String normalised = field.getName().toLowerCase(Locale.ROOT).replace("_", "");
                if (ALLOWED.contains(normalised)) {
                    continue;
                }
                FORBIDDEN.forEach((fragment, remedy) -> {
                    if (normalised.contains(fragment)) {
                        violations.add("%s.%s (%s) — %s".formatted(
                                clazz.getSimpleName(), field.getName(),
                                field.getRawType().getSimpleName(), remedy));
                    }
                });
            }
        }

        assertThat(eventsChecked)
                .as("This test found no DomainEvent implementations at all, which means it is asserting nothing. "
                    + "Either the import failed or the interface moved.")
                .isGreaterThan(10);

        assertThat(violations)
                .as("""
                    An event payload is a persisted jsonb row that is replayed, dead-lettered, logged, and — the \
                    one that matters — NOT reached by the deletion saga. The saga erases identity_*, profiles_* \
                    and the rest by user id; an email address inside an outbox payload is erased by none of it, \
                    so a deleted account leaves its address behind. That is an Article 17 failure that careful \
                    table-by-table erasure cannot fix.

                    Carry the identifier. A consumer that needs the value loads it and re-authorizes, which is \
                    also what makes replaying the event safe after the value has changed.

                    If a name below is a coincidental match, add it to ALLOWED with the reason.""")
                .isEmpty();
    }

    /**
     * The rule above is name-shaped, so it cannot see a payload that carries personal data inside a nested object
     * or a free-form map. This closes the widest version of that hole.
     *
     * <p>A {@code Map<String, Object>} in an event payload is an unbounded, unreviewable channel: whatever anybody
     * puts in it ends up in the outbox, and no field-name rule can inspect it.
     */
    @Test
    @DisplayName("no DomainEvent carries a free-form map or an arbitrary object")
    void domainEventsHaveNoUntypedEscapeHatch() {
        Set<String> violations = new TreeSet<>();

        for (JavaClass clazz : production) {
            boolean isEvent = clazz.getAllRawInterfaces().stream()
                    .anyMatch(i -> "com.nexora.platform.event.DomainEvent".equals(i.getFullName()));
            if (!isEvent) {
                continue;
            }
            for (JavaField field : clazz.getFields()) {
                if (field.getModifiers().contains(com.tngtech.archunit.core.domain.JavaModifier.STATIC)) {
                    continue;
                }
                String type = field.getRawType().getFullName();
                if ("java.util.Map".equals(type) || "java.lang.Object".equals(type)
                        || "com.fasterxml.jackson.databind.JsonNode".equals(type)) {
                    violations.add("%s.%s is %s".formatted(
                            clazz.getSimpleName(), field.getName(), field.getRawType().getSimpleName()));
                }
            }
        }

        assertThat(violations)
                .as("A free-form map in an event payload is an unreviewable channel into the outbox: whatever "
                    + "anybody puts in it persists, and no field-name rule can inspect it. Name the fields.")
                .isEmpty();
    }
}
