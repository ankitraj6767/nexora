package com.nexora.profiles.domain;

import com.nexora.platform.error.NexoraException;
import com.nexora.profiles.api.ProfileView;
import com.nexora.profiles.domain.ProfileLinkRules.LinkInput;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@DisplayName("ProfileLinkRules: what a profile may link to")
class ProfileLinkRulesTest {

    private static List<LinkInput> inputs(String... urls) {
        List<LinkInput> list = new ArrayList<>();
        for (String url : urls) {
            list.add(new LinkInput(url, null));
        }
        return list;
    }

    /** {@code field/code} of the single field error. */
    private static String codeOf(Throwable thrown) {
        NexoraException.FieldError error = ((NexoraException) thrown).details().get(0);
        return error.field() + "/" + error.code();
    }

    @Nested
    @DisplayName("normalise")
    class Normalise {

        @Test
        @DisplayName("keeps the order, trims, and stores a blank label as none")
        void keepsOrder() {
            List<ProfileView.Link> links = ProfileLinkRules.normalise(List.of(
                    new LinkInput(" https://example.com/shop ", "  Shop "),
                    new LinkInput("http://blog.example.org", "   ")));
            assertThat(links).containsExactly(
                    new ProfileView.Link("https://example.com/shop", "Shop"),
                    new ProfileView.Link("http://blog.example.org", null));
        }

        @Test
        @DisplayName("drops an entirely empty editor row, and treats null as no links")
        void dropsEmptyRows() {
            assertThat(ProfileLinkRules.normalise(List.of(new LinkInput("", ""), new LinkInput(null, null))))
                    .isEmpty();
            assertThat(ProfileLinkRules.normalise(null)).isEmpty();
        }

        @Test
        @DisplayName("allows five and refuses six")
        void atMostFive() {
            assertThat(ProfileLinkRules.normalise(inputs("https://a.example", "https://b.example",
                    "https://c.example", "https://d.example", "https://e.example"))).hasSize(5);
            assertThatThrownBy(() -> ProfileLinkRules.normalise(inputs("https://a.example", "https://b.example",
                    "https://c.example", "https://d.example", "https://e.example", "https://f.example")))
                    .isInstanceOf(NexoraException.class)
                    .satisfies(e -> assertThat(codeOf(e)).contains("TOO_MANY"));
        }

        @ParameterizedTest
        @ValueSource(strings = {
                "javascript:alert(1)", "data:text/html,hi", "ftp://files.example.com", "example.com",
                "https://localhost/", "https://yourbank.example@evil.example/", "https://exa mple.com",
                "mailto:someone@example.com"})
        @DisplayName("refuses what a page's website refuses")
        void sameRuleAsPages(String url) {
            assertThat(com.nexora.pages.domain.PageContactRules.websiteUrl(url)).isEmpty();
            assertThatThrownBy(() -> ProfileLinkRules.normalise(List.of(new LinkInput(url, "x"))))
                    .isInstanceOf(NexoraException.class)
                    .satisfies(e -> assertThat(codeOf(e)).contains("INVALID_URL"));
        }

        @Test
        @DisplayName("refuses a URL over 500 characters")
        void tooLong() {
            String url = "https://example.com/" + "a".repeat(481);
            assertThatThrownBy(() -> ProfileLinkRules.normalise(inputs(url)))
                    .satisfies(e -> assertThat(codeOf(e)).contains("INVALID_URL"));
        }

        @Test
        @DisplayName("refuses a duplicate, ignoring case")
        void duplicates() {
            assertThatThrownBy(() -> ProfileLinkRules.normalise(inputs("https://Example.com/x", "https://example.com/X")))
                    .satisfies(e -> assertThat(codeOf(e)).contains("DUPLICATE"));
        }

        @Test
        @DisplayName("needs a URL when a label was given")
        void labelWithoutUrl() {
            assertThatThrownBy(() -> ProfileLinkRules.normalise(List.of(new LinkInput(" ", "Portfolio"))))
                    .satisfies(e -> assertThat(codeOf(e)).contains("REQUIRED"));
        }

        @Test
        @DisplayName("bounds the label at 40 characters, counting an emoji once, and refuses bidi overrides")
        void labels() {
            String forty = "😀".repeat(40);
            assertThat(ProfileLinkRules.normalise(List.of(new LinkInput("https://a.example", forty))).get(0).label())
                    .isEqualTo(forty);
            assertThatThrownBy(() -> ProfileLinkRules.normalise(
                    List.of(new LinkInput("https://a.example", "x".repeat(41)))))
                    .satisfies(e -> assertThat(codeOf(e)).contains("TOO_LONG"));
            assertThatThrownBy(() -> ProfileLinkRules.normalise(
                    List.of(new LinkInput("https://a.example", "shop\u202Emoc.live"))))
                    .satisfies(e -> assertThat(codeOf(e)).contains("INVALID_CHARACTERS"));
            // The zero-width joiner inside an emoji sequence is fine.
            assertThat(ProfileLinkRules.normalise(
                    List.of(new LinkInput("https://a.example", "Dev \uD83D\uDC69\u200D\uD83D\uDCBB")))).hasSize(1);
        }
    }

    @Nested
    @DisplayName("withWebsite: the legacy single field edits the first link")
    class WithWebsite {

        private final List<ProfileView.Link> current = List.of(
                new ProfileView.Link("https://one.example", "One"),
                new ProfileView.Link("https://two.example", null));

        @Test
        @DisplayName("replaces the first link, dropping its now-wrong label")
        void replacesFirst() {
            assertThat(ProfileLinkRules.withWebsite(current, "https://new.example")).containsExactly(
                    new ProfileView.Link("https://new.example", null),
                    new ProfileView.Link("https://two.example", null));
        }

        @Test
        @DisplayName("is a no-op for the same address")
        void same() {
            assertThat(ProfileLinkRules.withWebsite(current, "https://ONE.example")).isEqualTo(current);
        }

        @Test
        @DisplayName("blank removes the first link")
        void blankRemoves() {
            assertThat(ProfileLinkRules.withWebsite(current, " ")).containsExactly(
                    new ProfileView.Link("https://two.example", null));
            assertThat(ProfileLinkRules.withWebsite(List.of(), "")).isEmpty();
        }

        @Test
        @DisplayName("becomes the only link when there were none, and promotes a later duplicate")
        void addsOrPromotes() {
            assertThat(ProfileLinkRules.withWebsite(List.of(), "https://a.example"))
                    .containsExactly(new ProfileView.Link("https://a.example", null));
            assertThat(ProfileLinkRules.withWebsite(current, "https://two.example"))
                    .containsExactly(new ProfileView.Link("https://two.example", null));
        }

        @Test
        @DisplayName("refuses an invalid address on the websiteUrl field")
        void invalid() {
            assertThatThrownBy(() -> ProfileLinkRules.withWebsite(current, "example.com"))
                    .satisfies(e -> assertThat(codeOf(e)).contains("websiteUrl").contains("INVALID_URL"));
        }
    }
}
