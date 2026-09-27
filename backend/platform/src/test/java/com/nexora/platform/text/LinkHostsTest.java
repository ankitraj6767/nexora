package com.nexora.platform.text;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class LinkHostsTest {

    @Test
    void lowerCasesAndStripsOneLeadingWww() {
        assertThat(LinkHosts.hostOf("https://WWW.Example.COM/path?q=1")).contains("example.com");
        assertThat(LinkHosts.hostOf("example.com")).contains("example.com");
        assertThat(LinkHosts.hostOf("http://www.www.example.com")).contains("www.example.com");
        assertThat(LinkHosts.hostOf("https://example.com.:8443/")).contains("example.com");
    }

    @Test
    void doesNotStripWwwWhenThatWouldLeaveASingleLabel() {
        assertThat(LinkHosts.hostOf("https://www.com")).contains("www.com");
    }

    @Test
    void userinfoIsNotTheHost() {
        assertThat(LinkHosts.hostOf("https://paypal.com@evil.test/login")).contains("evil.test");
    }

    @Test
    void internationalisedNamesBecomePunycode() {
        // A Cyrillic "а" in place of the Latin one: a different domain, and it must not match paypal.com.
        String homograph = LinkHosts.hostOf("https://p\u0430ypal.com/").orElseThrow();
        assertThat(homograph).startsWith("xn--").isNotEqualTo("paypal.com");
        assertThat(LinkHosts.hostOf("https://bücher.example/")).contains("xn--bcher-kva.example");
    }

    @Test
    void percentEscapesAreDecodedSoTheyCannotBypassAMatch() {
        assertThat(LinkHosts.hostOf("https://ev%69l.test/")).contains("evil.test");
    }

    @Test
    void parentDomainsStopAtTwoLabels() {
        assertThat(LinkHosts.candidates("a.b.evil.test")).containsExactly("a.b.evil.test", "b.evil.test", "evil.test");
        assertThat(LinkHosts.candidates("evil.test")).containsExactly("evil.test");
        assertThat(LinkHosts.candidates("10.0.0.1")).containsExactly("10.0.0.1");
    }

    @Test
    void findsTheHostsOfEveryLinkInText() {
        assertThat(LinkHosts.hostsIn("see https://A.example/x and http://www.b.example and plain c.example"))
                .containsExactly("a.example", "b.example");
        assertThat(LinkHosts.hostsIn(null)).isEmpty();
        assertThat(LinkHosts.hostsIn("")).isEmpty();
    }

    @Test
    void refusesThingsThatAreNotHosts() {
        assertThat(LinkHosts.hostOf(null)).isEmpty();
        assertThat(LinkHosts.hostOf("   ")).isEmpty();
        assertThat(LinkHosts.hostOf("https://")).isEmpty();
        assertThat(LinkHosts.hostOf("x".repeat(3000))).isEmpty();
        assertThat(List.of()).isEmpty();
    }
}
