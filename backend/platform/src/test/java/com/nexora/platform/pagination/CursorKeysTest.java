package com.nexora.platform.pagination;

import com.nexora.platform.error.NexoraException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** {@link CursorKeys}: composite keyset keys that survive a round trip at full timestamp precision. */
class CursorKeysTest {

    @Test
    @DisplayName("an instant round-trips at microsecond precision, which epoch millis would truncate")
    void microsecondsSurvive() {
        Instant precise = Instant.parse("2026-01-10T12:00:00.123456Z");
        String key = CursorKeys.join(7, precise.toString());
        String[] parts = CursorKeys.split(key, 2);
        assertThat(CursorKeys.number(parts[0])).isEqualTo(7);
        assertThat(CursorKeys.instant(parts[1])).isEqualTo(precise);
    }

    @Test
    @DisplayName("a decimal round-trips exactly")
    void decimals() {
        double score = 3.141592653589793;
        assertThat(CursorKeys.decimal(CursorKeys.split(CursorKeys.join(score), 1)[0])).isEqualTo(score);
    }

    @Test
    @DisplayName("a part that would break the signed payload's own separators is refused at join time")
    void refusesSeparators() {
        assertThatThrownBy(() -> CursorKeys.join("a|b")).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CursorKeys.join("a~b")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("a malformed key is INVALID_CURSOR, never a 500")
    void malformed() {
        assertThatThrownBy(() -> CursorKeys.split("only-one", 2)).isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> CursorKeys.instant("yesterday")).isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> CursorKeys.number("x")).isInstanceOf(NexoraException.class);
        assertThatThrownBy(() -> CursorKeys.decimal("NaN")).isInstanceOf(NexoraException.class);
    }
}
