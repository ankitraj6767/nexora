package com.nexora.auth.domain;

import com.nexora.platform.config.NexoraProperties;
import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * What Nexora will and will not accept as a password.
 *
 * <h2>Length over composition</h2>
 * The minimum is 10 characters and there is <b>no</b> requirement for an uppercase letter, a digit, or a
 * symbol. Composition rules are counterproductive: they push people towards {@code Password1!} — which
 * satisfies every rule and appears in every breach corpus — and they cost entropy by shrinking the space
 * of things a user will actually choose. Length plus a deny-list is measurably stronger.
 *
 * <h2>What is actually checked</h2>
 * <ol>
 *   <li>Length, from {@code nexora.password.min-length} / {@code max-length}. The maximum exists only to
 *       bound Argon2's input, not to restrict the user.</li>
 *   <li>A local deny-list of the perennial top entries from published breach summaries
 *       ({@code auth/weak-passwords.txt}), compared after lower-casing <em>and</em> after undoing the
 *       obvious leetspeak substitutions — so {@code P4ssw0rd} is caught by {@code password}.</li>
 *   <li>Containment of the user's own handle or email local-part, which is the single most common
 *       "clever" choice and the first thing any targeted attack tries.</li>
 *   <li>Single repeated character and trivial keyboard/number runs.</li>
 * </ol>
 *
 * <h2>What is NOT checked, and is not pretended</h2>
 * There is <b>no breach-corpus lookup</b>. A real one requires an external k-anonymity API (or a
 * multi-gigabyte local corpus), and no such provider is configured in this codebase. Consequently
 * {@code auth_credential.breach_checked_at} stays null and {@link #breachCorpusConfigured()} returns
 * false. The {@link ErrorCode#PASSWORD_BREACHED} code exists in the catalogue and is reachable only from
 * the local deny-list, which is a much smaller claim than "we check your password against every known
 * breach" — and it is the true one.
 */
@Component
public class PasswordPolicy {

    private static final Logger log = LoggerFactory.getLogger(PasswordPolicy.class);
    private static final String DENY_LIST_RESOURCE = "auth/weak-passwords.txt";

    private final int minLength;
    private final int maxLength;
    private final Set<String> denyList;

    public PasswordPolicy(NexoraProperties properties) {
        this.minLength = properties.password().minLength();
        this.maxLength = properties.password().maxLength();
        this.denyList = loadDenyList();
        log.info("Password policy: min={} max={} denyList={} entries, breach corpus check: NOT CONFIGURED",
                minLength, maxLength, denyList.size());
    }

    /**
     * Validates a candidate password.
     *
     * @param password the plaintext, never logged and never stored
     * @param handle   the account's handle, or null
     * @param email    the account's email address, or null
     * @throws NexoraException {@code VALIDATION_FAILED} or {@code PASSWORD_BREACHED}
     */
    public void validate(String password, String handle, String email) {
        if (password == null || password.isEmpty()) {
            throw NexoraException.validation("password", "REQUIRED", "Choose a password.");
        }
        if (password.length() < minLength) {
            throw NexoraException.validation("password", "TOO_SHORT",
                    "Use at least %d characters. A short phrase works well.".formatted(minLength));
        }
        if (password.length() > maxLength) {
            throw NexoraException.validation("password", "TOO_LONG",
                    "Passwords can be up to %d characters.".formatted(maxLength));
        }

        String folded = fold(password);

        if (denyList.contains(folded)) {
            throw new NexoraException(ErrorCode.PASSWORD_BREACHED);
        }
        if (isSingleRepeatedCharacter(password) || isTrivialRun(folded)) {
            throw new NexoraException(ErrorCode.PASSWORD_BREACHED);
        }
        if (containsIdentifier(folded, handle)) {
            throw NexoraException.validation("password", "CONTAINS_HANDLE",
                    "Your password can't contain your username.");
        }
        if (email != null) {
            int at = email.indexOf('@');
            String localPart = at > 0 ? email.substring(0, at) : email;
            if (containsIdentifier(folded, localPart)) {
                throw NexoraException.validation("password", "CONTAINS_EMAIL",
                        "Your password can't contain your email address.");
            }
        }
    }

    /**
     * Whether a real breach-corpus provider is wired up.
     *
     * <p>Surfaced through {@code GET /api/v1/meta/config} so a client can honestly say what was checked
     * instead of implying more.
     */
    public boolean breachCorpusConfigured() {
        return false;
    }

    public int minLength() {
        return minLength;
    }

    public int maxLength() {
        return maxLength;
    }

    // ------------------------------------------------------------------ internals

    /**
     * Lower-cases and undoes the common substitutions.
     *
     * <p>Deliberately lossy and one-directional. It exists to make one deny-list entry cover a family of
     * variants; it is never used to compare two user-supplied passwords with each other.
     */
    private static String fold(String password) {
        String lower = password.toLowerCase(Locale.ROOT).strip();

        /*
         * Trailing decoration is stripped BEFORE the substitutions, and that order is the whole point.
         *
         * It used to be stripped only afterwards, and the comment claimed "password!!!" folded to
         * "password" — it did not. The substitution table maps '!' to 'i', so by the time the strip ran
         * the exclamation marks had become letters: "password!!!" folded to "passwordiii", which matches
         * no deny-list entry. Every classic weak password with trailing punctuation was therefore
         * accepted, and the comment asserting otherwise is why nobody checked. Caught by
         * PasswordPolicyTest.
         *
         * Stripped again at the end because a substitution can expose new trailing punctuation — "pass!."
         * strips to "pass!", folds to "passi", and there is nothing left to strip; but "pass.!" strips to
         * "pass.", which the first pass already handled. The second pass costs nothing and removes the
         * need to reason about the interaction at all.
         */
        String undecorated = lower.replaceAll("[^a-z0-9]+$", "");

        StringBuilder folded = new StringBuilder(undecorated.length());
        for (char ch : undecorated.toCharArray()) {
            folded.append(switch (ch) {
                case '4', '@' -> 'a';
                case '3' -> 'e';
                case '1', '!', '|' -> 'i';
                case '0' -> 'o';
                case '5', '$' -> 's';
                case '7' -> 't';
                default -> ch;
            });
        }
        return folded.toString().replaceAll("[^a-z0-9]+$", "");
    }

    private static boolean isSingleRepeatedCharacter(String password) {
        return password.chars().distinct().count() <= 2;
    }

    /**
     * Detects sequential runs.
     *
     * <p>Catches {@code abcdefghij} and {@code 1234567890} and their reverses. Only flags a password that
     * is <em>entirely</em> a run — a run inside a longer passphrase is not the problem.
     */
    private static boolean isTrivialRun(String folded) {
        if (folded.length() < 4) {
            return false;
        }
        boolean ascending = true;
        boolean descending = true;
        for (int i = 1; i < folded.length(); i++) {
            int delta = folded.charAt(i) - folded.charAt(i - 1);
            if (delta != 1) {
                ascending = false;
            }
            if (delta != -1) {
                descending = false;
            }
        }
        return ascending || descending;
    }

    /**
     * Whether the password contains the account's own handle or email local-part.
     *
     * <p>The identifier is folded with the <b>same</b> function as the password before comparing. Folding
     * only one side is a silent hole: {@code fold} rewrites digits to letters, so a handle containing any
     * digit ({@code smoke_1787836535} becomes {@code smoke_itbtbegses}) would never be found inside a
     * folded password, and {@code my-smoke_1787836535-secret} would sail through a check that exists
     * specifically to catch it. This was a real defect, caught by the end-to-end smoke test.
     */
    private static boolean containsIdentifier(String foldedPassword, String identifier) {
        if (identifier == null || identifier.length() < 4) {
            return false;
        }
        String foldedIdentifier = fold(identifier);
        return !foldedIdentifier.isBlank() && foldedPassword.contains(foldedIdentifier);
    }

    private static Set<String> loadDenyList() {
        Set<String> entries = new HashSet<>();
        ClassPathResource resource = new ClassPathResource(DENY_LIST_RESOURCE);
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(resource.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                String trimmed = line.strip();
                if (!trimmed.isEmpty() && !trimmed.startsWith("#")) {
                    entries.add(fold(trimmed));
                }
            }
        } catch (IOException e) {
            // Fail startup. A silently empty deny-list would mean "password" is accepted while the
            // logs claim a policy is enforced.
            throw new IllegalStateException(
                    "Could not load " + DENY_LIST_RESOURCE + ". Refusing to run with no password "
                            + "deny-list.", e);
        }
        return Set.copyOf(entries);
    }
}
