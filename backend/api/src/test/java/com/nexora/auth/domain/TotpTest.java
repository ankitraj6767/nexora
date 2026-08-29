package com.nexora.auth.domain;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

import java.nio.charset.StandardCharsets;
import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link Totp} against the RFC 6238 known-answer vectors.
 *
 * <h2>Why this test is worth more than most</h2>
 * A TOTP implementation that is subtly wrong still works. Codes are generated and accepted, enrolment
 * succeeds, sign-in succeeds — and then it disagrees with every authenticator app in the world, which
 * presents as "users say the code is wrong" and is diagnosed as a clock problem. The published vectors are
 * the only thing that distinguishes "our generator agrees with our verifier" from "our generator agrees with
 * Google Authenticator", and only the second one matters.
 *
 * <p>The vectors below are from RFC 6238 Appendix B, the SHA-1 column, with the seed
 * {@code 12345678901234567890} as ASCII. They are reproduced as data rather than paraphrased: an
 * off-by-one in a transcribed expectation would make this test assert the bug.
 */
class TotpTest {

    /** The RFC's SHA-1 seed: the ASCII digits 1234567890, twice. */
    private static final byte[] RFC_SEED = "12345678901234567890".getBytes(StandardCharsets.US_ASCII);

    @Nested
    @DisplayName("RFC 6238 Appendix B vectors")
    class Vectors {

        /**
         * Epoch second, then the expected 8-digit code.
         *
         * <p>Eight digits rather than six, because that is what the RFC tabulates. Testing the six-digit
         * form against a truncated eight-digit expectation would be testing arithmetic on the expectation
         * rather than the implementation, so the six-digit case is asserted separately below with its own
         * derivation.
         */
        @ParameterizedTest(name = "t={0} -> {1}")
        @CsvSource({
                "59,          94287082",
                "1111111109,  07081804",
                "1111111111,  14050471",
                "1234567890,  89005924",
                "2000000000,  69279037",
                "20000000000, 65353130"
        })
        void generateMatchesThePublishedVector(long epochSecond, String expected) {
            long step = epochSecond / 30;
            assertThat(Totp.generate(RFC_SEED, step, 8)).isEqualTo(expected);
        }

        /**
         * The six-digit codes are the low six digits of the eight-digit ones, which is a property of the
         * truncation rather than a coincidence — {@code binary % 10^d}.
         *
         * <p>Asserted because six digits is what this product actually issues, and a bug that only affected
         * the modulus would pass every vector above.
         */
        @ParameterizedTest(name = "t={0} -> {1}")
        @CsvSource({
                "59,          287082",
                "1111111109,  081804",
                "1111111111,  050471",
                "1234567890,  005924",
                "2000000000,  279037",
                "20000000000, 353130"
        })
        void sixDigitCodesAreTheLowSixOfTheEight(long epochSecond, String expected) {
            long step = epochSecond / 30;
            assertThat(Totp.generate(RFC_SEED, step, 6)).isEqualTo(expected);
        }
    }

    @Nested
    @DisplayName("verification")
    class Verification {

        @Test
        void acceptsTheCurrentStepAndReturnsIt() {
            Instant now = Instant.ofEpochSecond(1_111_111_111L);
            long step = now.getEpochSecond() / 30;
            String code = Totp.generate(RFC_SEED, step, 6);

            assertThat(Totp.verify(RFC_SEED, code, now)).isEqualTo(step);
        }

        /**
         * The matched step is returned rather than a boolean, and that is what makes replay refusal possible:
         * {@code TotpEntity.isReplayOfCurrentStep} needs to know <em>which</em> step was accepted.
         *
         * <p>Asserted explicitly because a well-meaning simplification to {@code boolean} would compile
         * everywhere, pass a happy-path test, and silently remove the replay control.
         */
        @Test
        void acceptsOneStepEitherSideForClockDrift() {
            Instant now = Instant.ofEpochSecond(1_111_111_111L);
            long current = now.getEpochSecond() / 30;

            assertThat(Totp.verify(RFC_SEED, Totp.generate(RFC_SEED, current - 1, 6), now))
                    .as("a code from the previous window is accepted")
                    .isEqualTo(current - 1);
            assertThat(Totp.verify(RFC_SEED, Totp.generate(RFC_SEED, current + 1, 6), now))
                    .as("and one from the next, for a client running slightly ahead")
                    .isEqualTo(current + 1);
        }

        @Test
        void refusesAStepOutsideTheDriftWindow() {
            Instant now = Instant.ofEpochSecond(1_111_111_111L);
            long current = now.getEpochSecond() / 30;

            assertThat(Totp.verify(RFC_SEED, Totp.generate(RFC_SEED, current - 2, 6), now))
                    .as("two windows ago is too old")
                    .isEqualTo(-1);
            assertThat(Totp.verify(RFC_SEED, Totp.generate(RFC_SEED, current + 2, 6), now))
                    .isEqualTo(-1);
        }

        @Test
        void refusesTheWrongLengthWithoutHashing() {
            Instant now = Instant.ofEpochSecond(1_111_111_111L);
            assertThat(Totp.verify(RFC_SEED, "12345", now)).isEqualTo(-1);
            assertThat(Totp.verify(RFC_SEED, "1234567", now)).isEqualTo(-1);
        }

        @Test
        void refusesNonDigitsAndNull() {
            Instant now = Instant.ofEpochSecond(1_111_111_111L);
            assertThat(Totp.verify(RFC_SEED, "abcdef", now)).isEqualTo(-1);
            assertThat(Totp.verify(RFC_SEED, null, now)).isEqualTo(-1);
        }

        /**
         * Whitespace is stripped, because people paste codes with a space in the middle — authenticator apps
         * display {@code 123 456}.
         */
        @Test
        void toleratesWhitespaceInAPastedCode() {
            Instant now = Instant.ofEpochSecond(1_111_111_111L);
            long step = now.getEpochSecond() / 30;
            String code = Totp.generate(RFC_SEED, step, 6);
            String spaced = code.substring(0, 3) + " " + code.substring(3);

            assertThat(Totp.verify(RFC_SEED, spaced, now)).isEqualTo(step);
        }
    }

    @Nested
    @DisplayName("base32")
    class Base32 {

        /**
         * RFC 4648 base32, unpadded, which is what every authenticator app expects in an
         * {@code otpauth://} URI.
         *
         * <p>The expectation is the RFC 4648 test vector for the same input, so this asserts agreement with
         * the standard rather than with itself.
         */
        @Test
        void encodesTheRfc4648Vector() {
            assertThat(Totp.base32Encode("foobar".getBytes(StandardCharsets.US_ASCII)))
                    .isEqualTo("MZXW6YTBOI");
        }

        @Test
        void encodesEachRfc4648Prefix() {
            assertThat(Totp.base32Encode("f".getBytes(StandardCharsets.US_ASCII))).isEqualTo("MY");
            assertThat(Totp.base32Encode("fo".getBytes(StandardCharsets.US_ASCII))).isEqualTo("MZXQ");
            assertThat(Totp.base32Encode("foo".getBytes(StandardCharsets.US_ASCII))).isEqualTo("MZXW6");
            assertThat(Totp.base32Encode("foob".getBytes(StandardCharsets.US_ASCII))).isEqualTo("MZXW6YQ");
            assertThat(Totp.base32Encode("fooba".getBytes(StandardCharsets.US_ASCII))).isEqualTo("MZXW6YTB");
        }

        @Test
        void producesNoPadding() {
            assertThat(Totp.base32Encode("f".getBytes(StandardCharsets.US_ASCII))).doesNotContain("=");
        }
    }

    @Nested
    @DisplayName("secret generation")
    class SecretGeneration {

        /** 160 bits, the RFC 6238 recommendation for HMAC-SHA1. */
        @Test
        void generatesTwentyBytes() {
            assertThat(Totp.generateSecret()).hasSize(20);
        }

        @Test
        void generatesADifferentSecretEachTime() {
            assertThat(Totp.generateSecret()).isNotEqualTo(Totp.generateSecret());
        }
    }
}
