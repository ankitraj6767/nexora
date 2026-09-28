package com.nexora.identity.domain;

import com.nexora.platform.error.ErrorCode;
import com.nexora.platform.error.NexoraException;
import org.assertj.core.api.InstanceOfAssertFactories;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * What {@code PATCH /users/me/profile} accepts as {@code displayName}.
 *
 * <p>Asserted on the field error's {@code code} rather than its message, for the reason {@code PollAndShareTest}
 * records: the code is the stable half of the contract, and the message is copy.
 */
@DisplayName("display name validation")
class DisplayNameValidationTest {

    private static final int CONFIGURED = 50;

    @Test
    @DisplayName("surrounding whitespace is stripped, as registration strips it")
    void strips() {
        assertThat(DisplayNames.normalise("  Asha Rao \t", CONFIGURED)).isEqualTo("Asha Rao");
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "   ", "\u3000", "\n\t"})
    @DisplayName("blank is refused — there is no 'clear' for a name")
    void blankIsRefused(String raw) {
        assertRefused(raw, CONFIGURED, "BLANK");
    }

    @Test
    @DisplayName("null is refused as blank rather than throwing")
    void nullIsBlank() {
        assertRefused(null, CONFIGURED, "BLANK");
    }

    @Test
    @DisplayName("the limit is counted in code points, so an emoji name is not penalised for UTF-16")
    void countsCodePoints() {
        // 50 astral code points are 100 UTF-16 units. Registration's @Size would count 100; the configured limit,
        // which is what /meta/config publishes and the composer counts against, is 50 characters.
        String fifty = "😀".repeat(50);
        assertThat(DisplayNames.normalise(fifty, CONFIGURED)).isEqualTo(fifty);
        assertRefused(fifty + "😀", CONFIGURED, "TOO_LONG");
    }

    @Test
    @DisplayName("a lower configured limit is honoured")
    void configuredLimitApplies() {
        assertThat(DisplayNames.normalise("a".repeat(20), 20)).hasSize(20);
        assertRefused("a".repeat(21), 20, "TOO_LONG");
    }

    @Test
    @DisplayName("a configured limit above the column is clamped to varchar(50)")
    void clampedToColumn() {
        assertRefused("a".repeat(51), 500, "TOO_LONG");
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "Nexora\u202ESupport",     // right-to-left override
            "Ann\u2066a",              // bidi isolate
            "Zero\u200BWidth",         // zero width space
            "Bell\u0007",              // C0 control
            "Line\u2028Break",         // line separator
            "Soft\u00ADHyphen",        // soft hyphen renders nothing
            "\uFEFFBom",               // BOM
            "Blank\u3164Filler",       // Hangul filler renders blank
            "Private\uE000Use",
            "Mark\u200F"               // RLM
    })
    @DisplayName("invisible and text-reordering characters are refused")
    void invisibleCharactersAreRefused(String raw) {
        assertRefused(raw, CONFIGURED, "INVALID_CHARACTERS");
    }

    @Test
    @DisplayName("a lone surrogate is refused")
    void loneSurrogateIsRefused() {
        assertRefused("half\uD83D", CONFIGURED, "INVALID_CHARACTERS");
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "आशा राव",                 // Devanagari
            "می\u200Cخواهم",           // Persian needs ZWNJ
            "👨\u200D👩\u200D👧",        // a family emoji is joined with ZWJ
            "José Ñúñez",
            "李小龍",
            "O'Brien-Smith Jr."
    })
    @DisplayName("real names in real scripts, including the joiners they need, are accepted unchanged")
    void realNamesAreAccepted(String raw) {
        assertThat(DisplayNames.normalise(raw, CONFIGURED)).isEqualTo(raw);
    }

    @Test
    @DisplayName("confusables are not folded, matching registration — the name is stored as typed")
    void confusablesAreNotFolded() {
        // The handle carries the skeleton check; a display name is neither unique nor an identifier.
        assertThat(DisplayNames.normalise("Nеxora", CONFIGURED)).isEqualTo("Nеxora"); // Cyrillic е
    }

    private static void assertRefused(String raw, int max, String code) {
        assertThatThrownBy(() -> DisplayNames.normalise(raw, max))
                .isInstanceOf(NexoraException.class)
                .asInstanceOf(InstanceOfAssertFactories.type(NexoraException.class))
                .satisfies(thrown -> {
                    assertThat(thrown.code()).isEqualTo(ErrorCode.VALIDATION_FAILED);
                    assertThat(thrown.details()).singleElement().satisfies(detail -> {
                        assertThat(detail.field()).isEqualTo("displayName");
                        assertThat(detail.code()).isEqualTo(code);
                    });
                });
    }
}
