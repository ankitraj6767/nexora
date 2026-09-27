package com.nexora.identity.api;

import com.nexora.platform.error.NexoraException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("PhoneNumber")
class PhoneNumberTest {

    @ParameterizedTest
    @ValueSource(strings = {"+91 98765 43210", "+91-98765-43210", "(+91) 98765.43210", "0091 9876543210",
            " +919876543210 "})
    void decorationIsRemovedAndTheResultIsE164(String typed) {
        assertThat(PhoneNumber.parse(typed, "phone").e164()).isEqualTo("+919876543210");
    }

    @ParameterizedTest
    @ValueSource(strings = {"9876543210", "+0123456789", "+91 98765 4321x", "+1234", "+1234567890123456", "", "tel:+91"})
    void anythingThatIsNotAFullInternationalNumberIsRefused(String typed) {
        assertThatThrownBy(() -> PhoneNumber.parse(typed, "phone")).isInstanceOf(NexoraException.class);
    }

    @Test
    void theMaskShowsOnlyThePrefixAndTheLastFour() {
        PhoneNumber phone = PhoneNumber.parse("+919876543210", "phone");
        assertThat(phone.masked()).isEqualTo("+91••••••3210");
        assertThat(phone.lastDigits(2)).isEqualTo("10");
        assertThat(phone.toString()).doesNotContain("9876");
    }
}
