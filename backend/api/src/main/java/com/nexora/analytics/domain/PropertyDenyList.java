package com.nexora.analytics.domain;

import com.nexora.platform.text.BoundedRegex;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Refuses analytics properties that carry personal data.
 *
 * <h2>This class is the one the schema already claimed existed</h2>
 * {@code analytics_event.properties} carries the comment "No PII, no free text a user typed, no query
 * text, no bodies. Enforced by AnalyticsPropertyDenyListTest", and {@code EVENT_SCHEMA.md} §1.1 repeats
 * it. There was no such test and no such enforcement — the rule was stated twice, in the confident voice
 * of a control that exists, and nothing checked it. Same failure as {@code TimelinePruneWorker} and
 * {@code ErrorCodeDocumentationTest} before it: a comment describing a mechanism convincingly enough
 * that nobody looked.
 *
 * <h2>Two independent checks, because each misses what the other catches</h2>
 * <ul>
 *   <li><b>Field names</b> catch the well-intentioned mistake: somebody adds {@code bodyText} to an
 *       event because it would be useful. Catching it by name means it is caught even when the value in
 *       the fixture happens to be {@code "abc"}.</li>
 *   <li><b>Value shapes</b> catch what a name check cannot see: a property honestly called
 *       {@code failureCode} whose value is {@code "duplicate: alice@example.com"}. Names are chosen by a
 *       developer; values arrive from a client we do not control.</li>
 * </ul>
 *
 * <h2>A hit drops the event, and never logs the value</h2>
 * Not "strips the property". An event whose properties had to be edited is an event we do not
 * understand, and quietly repairing it would leave the client bug in place forever while the metric it
 * feeds drifts. Dropping the row makes the bug visible in the ingestion response and in
 * {@code nexora.analytics.events.dropped} straight away.
 *
 * <p>The rejection carries the offending property <b>path only</b>. Reporting the value would copy the
 * personal data we just refused to store into the application log, which has a different retention, a
 * wider readership and no deletion path tied to the account. A deny-list that leaks what it caught is
 * worse than none, because it also creates a record that looks harmless.
 *
 * <h2>Bounded, because the payload is attacker-controlled</h2>
 * The walk has a depth cap and a node cap, and every pattern runs through {@link BoundedRegex} — whose
 * own contract says a caller evaluating a deny-list must treat an exhausted budget as a denial, which is
 * what {@link #firstViolation} does. A catastrophic backtrack inside a privacy control is a denial of
 * service that gets resolved by switching the control off.
 */
@Component
public class PropertyDenyList {

    /**
     * Maximum nesting depth walked.
     *
     * <p>Four. Analytics properties are flat by design — identifiers and enumerations — and the only
     * legitimate nesting in the envelope is {@code context.screen.{width,height,density}}. A payload
     * nested deeper is refused rather than walked, because "we stopped checking below depth N" is a hole
     * somebody can aim at.
     */
    private static final int MAX_DEPTH = 4;

    /** Maximum values examined per event, so a wide payload cannot be used as a CPU sink. */
    private static final int MAX_NODES = 512;

    /**
     * The longest a string property may be.
     *
     * <p>120 characters. Every legitimate value in the registry is an identifier, an enumeration or a
     * number, and the longest is a UUID at 36. A value longer than this is free text whether or not it
     * matches a shape pattern, and free text is what §1.1 forbids. This catches what the shape patterns
     * cannot: a sentence somebody typed containing no address, no URL and no phone number.
     *
     * <p>It also bounds every regex below to a 120-character input, which is why budget exhaustion is
     * near-impossible here rather than merely handled.
     */
    private static final int MAX_STRING_LENGTH = 120;

    /**
     * Property names that may never appear, at any depth, in {@code properties} or {@code context}.
     *
     * <p>Compared after stripping non-alphanumerics and lowercasing, so {@code body_text},
     * {@code bodyText} and {@code BODY-TEXT} are one entry. Matched as a substring rather than by
     * equality: {@code messageBodyPreview} has to be caught by {@code body}, and enumerating every
     * compound a developer might invent is a losing game.
     */
    private static final Set<String> DENIED_NAME_FRAGMENTS = Set.of(
            // Content somebody typed.
            "body", "text", "caption", "bio", "content", "excerpt", "preview",
            "snippet", "transcript", "prose", "rationale", "note",
            // Search queries. Length, language and result count are permitted, under their own names.
            "query", "searchterm", "keyword",
            // Contact details.
            "email", "mail", "phone", "msisdn", "e164", "contact", "address",
            // Names and handles. A handle is public, but it is also a durable person-identifier, and the
            // analytics schema joins on actor_key precisely so that it never needs one.
            "handle", "username", "displayname", "fullname", "firstname", "lastname", "realname",
            // Network and location.
            "ipaddress", "useragent", "latitude", "longitude", "coordinate", "geo",
            "postcode", "zipcode", "street",
            // URLs, including signed media URLs, which are PII-adjacent and are also credentials.
            "url", "uri", "href", "signedurl", "downloadurl",
            // Credentials, which have no business here at all.
            "password", "token", "secret", "authorization", "cookie", "otp", "pin");

    /**
     * Names containing a denied fragment that are nonetheless permitted.
     *
     * <p>Every entry is a name the registry actually uses, and each is a length, count or enumeration
     * <em>derived</em> from something denied — which is the entire design of the schema. Matched
     * exactly, never as a substring: an allow-list matched by substring would re-open everything it was
     * meant to narrow.
     */
    private static final Set<String> ALLOWED_EXACT_NAMES = Set.of(
            // Lengths and counts of user content.
            "bodylength", "querylength", "textlength",
            // Enumerations about content rather than the content.
            // "hasalttext", not "hasaltext" — hasAltText normalises to h-a-s-a-l-t-t-e-x-t. The
            // one-character version of this entry silently refused every post_created event, because
            // hasAltText is a registry property and `text` is a denied fragment.
            "querylanguage", "contenttype", "hasalttext", "hadtypocorrection",
            // Product surfaces, not user content. `deepLink` is in the registry for app_opened and its
            // value is our own scheme.
            "deeplink", "haslink", "linkcount",
            // Failure and error codes: enumerated values from our own catalogue.
            "failurecode", "errorcode", "code", "reasoncode",
            // Identifiers we do store. Opaque uuids scoped to our own system.
            "postid", "commentid", "mediaid", "storyid", "itemid", "notificationid",
            "conversationid", "communityid", "targetid", "resultid", "decisionid", "requestid",
            "targetuserid", "authorid", "userid", "sessionid", "anonymousid", "correlationid");

    private final Map<String, BoundedRegex> valueShapes;

    public PropertyDenyList(MeterRegistry meterRegistry) {
        // LinkedHashMap so the reported reason is deterministic when a value matches more than one
        // shape. A test that asserts "this looks like an email" must not start reading "looks like a
        // phone number" because a Set reordered.
        Map<String, BoundedRegex> shapes = new LinkedHashMap<>();
        shapes.put("an email address", BoundedRegex.compile(
                "analytics-deny-email", "[\\w.+-]{1,64}@[\\w-]{1,63}\\.[A-Za-z]{2,24}", meterRegistry));
        shapes.put("a URL", BoundedRegex.compile(
                "analytics-deny-url", "(?:https?|ftp|s3)://\\S{3,}", meterRegistry));
        shapes.put("a token", BoundedRegex.compile(
                "analytics-deny-token",
                "[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}", meterRegistry));
        shapes.put("an IPv4 address", BoundedRegex.compile(
                "analytics-deny-ipv4", "(?:\\d{1,3}\\.){3}\\d{1,3}", meterRegistry));
        // Two or more hextet groups before the last, so a wall-clock time like 10:30 does not match.
        shapes.put("an IPv6 address", BoundedRegex.compile(
                "analytics-deny-ipv6", "(?:[0-9A-Fa-f]{1,4}:){2,7}[0-9A-Fa-f]{1,4}", meterRegistry));
        // Eight or more digits, so a numeric id, a duration or a byte count is not a phone number.
        shapes.put("a phone number", BoundedRegex.compile(
                "analytics-deny-phone", "\\+?\\d[\\d\\s().-]{7,20}\\d", meterRegistry));
        this.valueShapes = Map.copyOf(shapes);
        this.shapeOrder = List.copyOf(shapes.keySet());
    }

    private final List<String> shapeOrder;

    /**
     * Checks one event's context and property maps.
     *
     * @return the offending path and reason, or empty when the payload is acceptable
     */
    public Optional<String> firstViolation(Map<String, Object> context,
                                           Map<String, Object> properties) {
        Counter budget = new Counter();
        Optional<String> inContext = walk("context", context, 0, budget);
        if (inContext.isPresent()) {
            return inContext;
        }
        return walk("properties", properties, 0, budget);
    }

    private Optional<String> walk(String path, Object node, int depth, Counter budget) {
        if (node == null) {
            return Optional.empty();
        }
        if (depth > MAX_DEPTH) {
            return Optional.of(path + " (nested deeper than " + MAX_DEPTH + ")");
        }
        if (budget.exceeded()) {
            return Optional.of(path + " (payload exceeds " + MAX_NODES + " values)");
        }

        if (node instanceof Map<?, ?> map) {
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                String key = String.valueOf(entry.getKey());
                String childPath = path + "." + key;
                if (isDeniedName(key)) {
                    return Optional.of(childPath + " (denied property name)");
                }
                Optional<String> nested = walk(childPath, entry.getValue(), depth + 1, budget);
                if (nested.isPresent()) {
                    return nested;
                }
            }
            return Optional.empty();
        }

        if (node instanceof Iterable<?> items) {
            int index = 0;
            for (Object item : items) {
                Optional<String> nested = walk(path + "[" + index++ + "]", item, depth + 1, budget);
                if (nested.isPresent()) {
                    return nested;
                }
            }
            return Optional.empty();
        }

        budget.count();
        if (node instanceof String value) {
            return checkValue(path, value);
        }
        // Numbers, booleans and nulls carry no free text. Nothing to check.
        return Optional.empty();
    }

    /**
     * Whether a property name is refused.
     *
     * <p>The allow-list is consulted first and matched exactly, so {@code bodyLength} survives while
     * {@code body} and {@code bodyPreview} do not.
     */
    static boolean isDeniedName(String rawName) {
        String normalised = normalise(rawName);
        if (normalised.isEmpty() || ALLOWED_EXACT_NAMES.contains(normalised)) {
            return false;
        }
        for (String fragment : DENIED_NAME_FRAGMENTS) {
            if (normalised.contains(fragment)) {
                return true;
            }
        }
        return false;
    }

    private Optional<String> checkValue(String path, String value) {
        if (value.isEmpty()) {
            return Optional.empty();
        }
        if (value.length() > MAX_STRING_LENGTH) {
            // Reported by length, never by content. The message exists to let a developer find the
            // property; the value is precisely what must not travel.
            return Optional.of(path + " (string of " + value.length() + " characters exceeds "
                    + MAX_STRING_LENGTH + "; free text is not permitted)");
        }
        int spaces = countWhitespace(value);
        if (spaces > MAX_WHITESPACE) {
            // The sharper half of the free-text check, and the one that actually does the work.
            //
            // Length alone is a weak control: a 119-character sentence is prose and passes it. Every
            // legitimate value in the registry is an identifier, an enumeration, a version or a locale,
            // and none of those contain whitespace at all — so more than a couple of spaces is the
            // clearest available signal that a human typed this. Found by a test whose fixture happened
            // to be exactly 120 characters and therefore slipped through the length check.
            return Optional.of(path + " (" + (spaces + 1) + " whitespace-separated words; "
                    + "free text is not permitted)");
        }
        for (String reason : shapeOrder) {
            try {
                if (valueShapes.get(reason).find(value)) {
                    return Optional.of(path + " (value looks like " + reason + ")");
                }
            } catch (BoundedRegex.BudgetExceededException e) {
                // BoundedRegex's contract: an abandoned match is not "no match". A deny-list that
                // cannot finish must deny, or an input crafted to exhaust the budget becomes the way
                // through it.
                return Optional.of(path + " (deny-list check could not complete)");
            }
        }
        return Optional.empty();
    }

    /**
     * How many whitespace characters a value may contain.
     *
     * <p>Two, so a three-word value survives. Nothing in the registry legitimately has even one — the
     * allowance exists for enumeration labels that might reasonably be written {@code "not interested"}
     * rather than {@code NOT_INTERESTED}, not because prose is expected.
     */
    private static final int MAX_WHITESPACE = 2;

    private static int countWhitespace(String value) {
        int count = 0;
        for (int i = 0; i < value.length(); i++) {
            if (Character.isWhitespace(value.charAt(i))) {
                count++;
            }
        }
        return count;
    }

    private static String normalise(String rawName) {
        if (rawName == null) {
            return "";
        }
        StringBuilder out = new StringBuilder(rawName.length());
        for (char c : rawName.toLowerCase(Locale.ROOT).toCharArray()) {
            if (Character.isLetterOrDigit(c)) {
                out.append(c);
            }
        }
        return out.toString();
    }

    /** The refused fragments, for the test that asserts the list has not silently shrunk. */
    public static List<String> deniedNameFragments() {
        return DENIED_NAME_FRAGMENTS.stream().sorted().toList();
    }

    private static final class Counter {
        private int examined;

        void count() {
            examined++;
        }

        boolean exceeded() {
            return examined > MAX_NODES;
        }
    }
}
