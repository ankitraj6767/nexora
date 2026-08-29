package com.nexora.auth.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import com.nexora.testing.PropertiesFixture;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@link PasswordPolicy}, including the folding rule that a real defect turned on.
 *
 * <h2>The one that matters most</h2>
 * {@code containsIdentifier} folds <em>both</em> sides before comparing. Folding only the password is a silent
 * hole, and it was a real one: {@code fold} rewrites digits to letters, so a handle containing any digit —
 * {@code smoke_1787836535} becomes {@code smoke_itbtbegses} — could never be found inside a folded password,
 * and {@code my-smoke_1787836535-secret} sailed through the check that exists specifically to catch it. That is
 * the shape of bug this class of test exists for: the control was present, ran on every registration, and did
 * nothing for any handle with a digit in it.
 */
class PasswordPolicyTest {

    private final PasswordPolicy policy = new PasswordPolicy(PropertiesFixture.defaults());

    private void accepts(String password, String handle, String email) {
        assertThatCode(() -> policy.validate(password, handle, email)).doesNotThrowAnyException();
    }

    /**
     * Asserts the refusal and returns the field-level code.
     *
     * <h2>Why the code and not the message</h2>
     * {@code NexoraException.validation} sets the exception's own message to the {@code VALIDATION_FAILED}
     * envelope text — "Some of the information you entered isn't valid." — and puts the specific reason in
     * {@code details()}. So asserting on {@code getMessage()} tests the envelope, which is the same for every
     * validation failure in the product and would pass whichever rule fired. The first version of this test
     * did exactly that and would have passed if a length refusal had been reported as a handle-containment
     * one.
     */
    private String refusalCode(String password, String handle, String email) {
        NexoraException thrown = refusal(password, handle, email);
        assertThat(thrown.details())
                .as("a validation refusal must name the field, or a client cannot highlight it")
                .isNotEmpty();
        return thrown.details().get(0).code();
    }

    /**
     * The refusal itself, for the two rules that carry no field detail.
     *
     * <p>{@code PASSWORD_BREACHED} is thrown as a bare error code rather than a field error, because "this
     * password appears in a breach list" is not a problem with the shape of one field — it is a refusal of the
     * value. So it has no {@code details()} and has to be asserted differently, which is worth having a
     * separate helper for rather than making the common one tolerate an empty list.
     */
    private NexoraException refusal(String password, String handle, String email) {
        return org.junit.jupiter.api.Assertions.assertThrows(
                NexoraException.class, () -> policy.validate(password, handle, email));
    }

    @Nested
    @DisplayName("length")
    class Length {

        @Test
        void refusesSomethingShorterThanTheMinimum() {
            assertThat(refusalCode("short", "amara", "amara@nexora.test")).isEqualTo("TOO_SHORT");
        }

        @Test
        void acceptsExactlyTheMinimum() {
            accepts("quiet-fern", "amara", "amara@nexora.test");
        }

        /** The maximum exists only to bound Argon2's input, not to restrict the user. */
        @Test
        void refusesSomethingAbsurdlyLong() {
            String tooLong = "a-long-passphrase-".repeat(20);
            assertThat(refusalCode(tooLong, "amara", "amara@nexora.test")).isEqualTo("TOO_LONG");
        }

        @Test
        void refusesNullAndEmpty() {
            assertThatThrownBy(() -> policy.validate(null, "amara", "a@b.test"))
                    .isInstanceOf(NexoraException.class);
            assertThatThrownBy(() -> policy.validate("", "amara", "a@b.test"))
                    .isInstanceOf(NexoraException.class);
        }
    }

    @Nested
    @DisplayName("no composition rules")
    class Composition {

        /**
         * Length over composition, deliberately. Composition rules push people towards {@code Password1!} —
         * which satisfies every rule and appears in every breach corpus — and cost entropy by shrinking the
         * space of things anybody will actually choose.
         *
         * <p>Asserted as a positive: these must all be <em>accepted</em>. A future "hardening" change that adds
         * an uppercase requirement fails here and has to argue with the reasoning rather than slipping in.
         */
        @ParameterizedTest
        @ValueSource(strings = {
                "correct horse battery staple",
                "all lower case and no digits",
                "spaces are fine too",
                "ceramics sourdough and one old dog"
        })
        void acceptsALowercaseUnpunctuatedPassphrase(String password) {
            accepts(password, "amara", "amara@nexora.test");
        }
    }

    @Nested
    @DisplayName("the deny list")
    class DenyList {

        /**
         * A denied entry that is long enough to reach the deny list.
         *
         * <p>{@code password} itself never does, and that is worth knowing: it is eight characters against a
         * ten-character minimum, so it is refused for <b>length</b> and the deny list is never consulted. Most
         * classic weak passwords are in the same position. The list earns its keep on the longer entries —
         * {@code password123}, {@code correcthorsebatterystaple}, {@code qwertyuiop} — and the tests below use
         * those so they are actually exercising the list rather than the length check.
         */
        @Test
        void refusesAPerennialBreachEntry() {
            assertThat(refusal("password123", "amara", "amara@nexora.test").code())
                    .isEqualTo(ErrorCode.PASSWORD_BREACHED);
        }

        /**
         * The length check runs first, so a short denied entry is refused for length.
         *
         * <p>Asserted rather than left implicit, because it means the deny list is doing less work than its
         * size suggests: every entry under ten characters is unreachable. That is not a defect — the password
         * is refused either way — but somebody counting deny-list entries as a measure of coverage would be
         * counting wrong.
         */
        @Test
        void aShortDeniedEntryIsRefusedForLengthBeforeTheListIsConsulted() {
            assertThat(refusalCode("password", "amara", "amara@nexora.test")).isEqualTo("TOO_SHORT");
            assertThat(refusalCode("qwerty", "amara", "amara@nexora.test")).isEqualTo("TOO_SHORT");
        }

        /**
         * Folding is what makes one deny-list entry cover a family of variants, so leetspeak does not buy
         * anything.
         *
         * <p>{@code password123!!!} is the case that found a real defect: the fold used to apply its
         * substitutions before stripping trailing decoration, and {@code !} maps to {@code i} — so the strip
         * had nothing left to remove and the password folded to {@code passwordieeiii}, matching nothing.
         */
        @ParameterizedTest
        @ValueSource(strings = {
                "P4ssw0rd123",
                "p@ssword123",
                "PASSWORD123",
                "password123!!!",
                "Pa$$w0rd123",
                "  password123  ",
                "qwertyu!op",
                "c0rrecthorsebatterystaple"
        })
        void refusesTheLeetspeakVariantsOfADeniedEntry(String password) {
            assertThatThrownBy(() -> policy.validate(password, "amara", "amara@nexora.test"))
                    .as("%s should fold to a denied entry", password)
                    .isInstanceOf(NexoraException.class);
        }

        @Test
        void refusesASingleRepeatedCharacter() {
            assertThat(refusal("aaaaaaaaaaaa", "amara", "amara@nexora.test").code())
                    .isEqualTo(ErrorCode.PASSWORD_BREACHED);
        }

        /** Only a password that is <em>entirely</em> a run: a run inside a passphrase is not the problem. */
        @Test
        void refusesATrivialRunButNotARunInsideAPassphrase() {
            assertThat(refusal("abcdefghij", "amara", "amara@nexora.test").code())
                    .isEqualTo(ErrorCode.PASSWORD_BREACHED);
            assertThat(refusal("1234567890", "amara", "amara@nexora.test").code())
                    .isEqualTo(ErrorCode.PASSWORD_BREACHED);

            accepts("my abcdef ferns", "amara", "amara@nexora.test");
        }
    }

    @Nested
    @DisplayName("containment of the account's own identifiers")
    class Containment {

        @Test
        void refusesAPasswordContainingTheHandle() {
            assertThat(refusalCode("my-amara-secret", "amara", "x@nexora.test"))
                    .isEqualTo("CONTAINS_HANDLE");
        }

        /**
         * The email local part is checked separately from the handle, and reported separately, because a
         * client highlighting the wrong field is a client telling somebody to change the wrong thing.
         */
        @Test
        void refusesAPasswordContainingTheEmailLocalPart() {
            assertThat(refusalCode("my-okafor-secret", "zzzz", "okafor@nexora.test"))
                    .isEqualTo("CONTAINS_EMAIL");
        }

        /**
         * The defect. A handle with a digit in it folds — {@code amara2026} becomes {@code amaraeoae} — so
         * comparing a folded password against an <em>unfolded</em> handle finds nothing. Every account whose
         * handle contained a digit could use its own handle as its password.
         */
        @Test
        void refusesAHandleWithDigitsInIt() {
            assertThat(refusalCode("my-amara2026-secret", "amara2026", "x@nexora.test"))
                    .as("folding only one side lets this through")
                    .isEqualTo("CONTAINS_HANDLE");
        }

        /** And the leetspeak direction of the same hole. */
        @Test
        void refusesALeetspeakedHandle() {
            assertThat(refusalCode("my-4m4r4-secret", "amara", "x@nexora.test"))
                    .isEqualTo("CONTAINS_HANDLE");
        }

        @Test
        void isCaseInsensitive() {
            assertThat(refusalCode("my-AMARA-secret", "amara", "x@nexora.test"))
                    .isEqualTo("CONTAINS_HANDLE");
        }

        /**
         * An identifier under four characters is not checked. A three-letter handle appears inside too many
         * legitimate passphrases for containment to mean anything, and refusing them would make short handles
         * unusable.
         */
        @Test
        void ignoresAnIdentifierTooShortToBeMeaningful() {
            accepts("the ceramics of ida", "ida", "ida@nexora.test");
        }

        @Test
        void toleratesMissingIdentifiers() {
            accepts("quiet ferns in the gully", null, null);
        }

        /** An email with no {@code @} is treated as its own local part rather than skipped. */
        @Test
        void handlesAMalformedEmail() {
            assertThat(refusalCode("my-okafor-secret", "zzzz", "okafor"))
                    .isEqualTo("CONTAINS_EMAIL");
        }
    }

    @Nested
    @DisplayName("what is not claimed")
    class Honesty {

        /**
         * There is no breach-corpus lookup, and the policy says so rather than implying one.
         *
         * <p>This assertion exists to keep the claim honest in both directions: if somebody wires up a real
         * k-anonymity provider, this test fails and forces the documentation and
         * {@code GET /meta/config} to be updated with it.
         */
        @Test
        void noBreachCorpusIsConfigured() {
            assertThat(policy.breachCorpusConfigured())
                    .as("if this becomes true, PasswordPolicy's javadoc and /meta/config must change too")
                    .isFalse();
        }

        /**
         * {@code PASSWORD_BREACHED} is reachable only from the local deny-list, which is a much smaller claim
         * than "we check every known breach" — and it is the true one.
         */
        @Test
        void theBreachedCodeComesFromTheLocalDenyListOnly() {
            assertThat(refusal("password123", "amara", "amara@nexora.test").code())
                    .isEqualTo(ErrorCode.PASSWORD_BREACHED);
        }

        @Test
        void reportsItsOwnBounds() {
            assertThat(policy.minLength()).isEqualTo(10);
            assertThat(policy.maxLength()).isEqualTo(128);
        }
    }
}
