package com.nexora.identity.api;

import com.nexora.platform.error.NexoraException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("ContentLanguages: the languages somebody reads posts in")
class ContentLanguagesTest {

    private static String codeOf(Throwable thrown) {
        NexoraException.FieldError error = ((NexoraException) thrown).details().get(0);
        return error.field() + "/" + error.code();
    }

    @Test
    @DisplayName("every supported code is a real ISO-639-1 code, listed once")
    void closedListIsIso6391() {
        Set<String> iso = new HashSet<>(Arrays.asList(Locale.getISOLanguages()));
        // The JDK has spelled Hebrew and Indonesian both ways across releases.
        iso.addAll(List.of("he", "id", "iw", "in"));
        assertThat(ContentLanguages.SUPPORTED).allSatisfy(code -> {
            assertThat(code).matches("^[a-z]{2}$");
            assertThat(iso).contains(code);
        });
        assertThat(new HashSet<>(ContentLanguages.SUPPORTED)).hasSameSizeAs(ContentLanguages.SUPPORTED);
        assertThat(ContentLanguages.SUPPORTED).contains("en", "hi", "ta", "bn", "ur", "ar");
    }

    @Test
    @DisplayName("reduces tags to their primary subtag, keeps the chosen order, drops repeats")
    void normalises() {
        assertThat(ContentLanguages.normalise(List.of("hi-IN", "EN", " ta ", "hi", "en_GB")))
                .containsExactly("hi", "en", "ta");
    }

    @Test
    @DisplayName("an empty list is valid and means no preference")
    void emptyClears() {
        assertThat(ContentLanguages.normalise(List.of())).isEmpty();
        assertThat(ContentLanguages.normalise(null)).isEmpty();
    }

    @Test
    @DisplayName("refuses a code outside the list, and a blank entry")
    void refusesUnsupported() {
        assertThatThrownBy(() -> ContentLanguages.normalise(List.of("en", "xx")))
                .satisfies(e -> assertThat(codeOf(e)).isEqualTo("contentLanguages/UNSUPPORTED"));
        assertThatThrownBy(() -> ContentLanguages.normalise(List.of("en", " ")))
                .satisfies(e -> assertThat(codeOf(e)).isEqualTo("contentLanguages/UNSUPPORTED"));
        List<String> withNull = new ArrayList<>();
        withNull.add(null);
        assertThatThrownBy(() -> ContentLanguages.normalise(withNull))
                .satisfies(e -> assertThat(codeOf(e)).isEqualTo("contentLanguages/UNSUPPORTED"));
    }

    @Test
    @DisplayName("allows ten distinct languages and refuses eleven")
    void atMostTen() {
        List<String> ten = ContentLanguages.SUPPORTED.subList(0, 10);
        assertThat(ContentLanguages.normalise(ten)).hasSize(10);
        // Repeats do not count against the limit.
        List<String> tenWithRepeats = new ArrayList<>(ten);
        tenWithRepeats.addAll(ten);
        assertThat(ContentLanguages.normalise(tenWithRepeats)).hasSize(10);
        assertThatThrownBy(() -> ContentLanguages.normalise(ContentLanguages.SUPPORTED.subList(0, 11)))
                .satisfies(e -> assertThat(codeOf(e)).isEqualTo("contentLanguages/TOO_MANY"));
    }

    @Test
    @DisplayName("the stored value fits identity_user.content_languages varchar(29)")
    void fitsTheColumn() {
        assertThat(String.join(",", ContentLanguages.SUPPORTED.subList(0, ContentLanguages.MAX))).hasSize(29);
    }

    @Test
    @DisplayName("primarySubtag lower-cases and cuts at the first separator")
    void primarySubtag() {
        assertThat(ContentLanguages.primarySubtag("pt-BR")).isEqualTo("pt");
        assertThat(ContentLanguages.primarySubtag("ZH_Hant_TW")).isEqualTo("zh");
        assertThat(ContentLanguages.primarySubtag("hi")).isEqualTo("hi");
        assertThat(ContentLanguages.primarySubtag("  ")).isNull();
        assertThat(ContentLanguages.primarySubtag(null)).isNull();
        assertThat(ContentLanguages.primarySubtag("-x")).isNull();
    }
}
