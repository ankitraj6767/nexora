package com.nexora.platform.http;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.net.InetAddress;
import java.net.UnknownHostException;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * {@link AddressPolicy}.
 *
 * <h2>Why every literal here is parsed and never resolved</h2>
 * {@link InetAddress#getByName(String)} performs a DNS lookup for a name but only parsing for a literal.
 * Every input below is a literal, so this suite makes no network calls and cannot fail because a
 * resolver is slow or a CI runner has no DNS — which matters, because a network-dependent test of a
 * network-security control is one that gets disabled the first time it flakes.
 */
class AddressPolicyTest {

    private static InetAddress at(String literal) {
        try {
            return InetAddress.getByName(literal);
        } catch (UnknownHostException e) {
            throw new AssertionError("literal did not parse: " + literal, e);
        }
    }

    @Nested
    @DisplayName("the addresses an SSRF is aiming at")
    class HighValueTargets {

        @Test
        @DisplayName("169.254.169.254 — cloud instance metadata")
        void cloudMetadataIsDenied() {
            // The single most valuable SSRF target in existence: on a pre-IMDSv2 instance one
            // unauthenticated GET returns role credentials.
            assertThat(AddressPolicy.isPermitted(at("169.254.169.254"))).isFalse();
            assertThat(AddressPolicy.describe(at("169.254.169.254")))
                    .get().asString().contains("metadata");
        }

        @ParameterizedTest
        @ValueSource(strings = {
                "127.0.0.1", "127.0.0.2", "127.255.255.254",
                "0.0.0.0",
                "10.0.0.1", "10.255.255.255",
                "172.16.0.1", "172.31.255.255",
                "192.168.0.1", "192.168.255.255",
                "169.254.0.1",
                "100.64.0.1", "100.127.255.255",
        })
        void privateAndLoopbackIpv4IsDenied(String literal) {
            assertThat(AddressPolicy.isPermitted(at(literal)))
                    .as("%s must be denied", literal)
                    .isFalse();
        }

        @Test
        @DisplayName("0.0.0.0 is denied, because on Linux it routes to localhost")
        void unspecifiedIsDenied() {
            assertThat(AddressPolicy.isPermitted(at("0.0.0.0"))).isFalse();
        }
    }

    @Nested
    @DisplayName("the IPv6 gaps the JDK's own helpers leave open")
    class Ipv6Gaps {

        @Test
        @DisplayName("fc00::/7 is denied even though isSiteLocalAddress() returns false for it")
        void uniqueLocalIsDenied() throws UnknownHostException {
            // This is the reason the CIDR table exists. Inet6Address.isSiteLocalAddress tests the
            // deprecated fec0::/10, so a policy built on the JDK helper leaves all real IPv6 private
            // space reachable. Asserted together so the gap is visible rather than described.
            InetAddress unique = InetAddress.getByName("fd00::1");
            assertThat(unique.isSiteLocalAddress())
                    .as("the JDK helper does not consider fd00::1 site-local")
                    .isFalse();
            assertThat(AddressPolicy.isPermitted(unique))
                    .as("but the policy must still deny it")
                    .isFalse();
        }

        @ParameterizedTest
        @ValueSource(strings = {
                "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1",
                "ff02::1", "2001:db8::1", "2002::1", "100::1", "64:ff9b::1",
        })
        void reservedIpv6IsDenied(String literal) {
            assertThat(AddressPolicy.isPermitted(at(literal)))
                    .as("%s must be denied", literal)
                    .isFalse();
        }

        @Test
        @DisplayName("NAT64 is denied because it is a route into IPv4 space")
        void nat64IsDenied() {
            // 64:ff9b::7f00:1 embeds 127.0.0.1. On a dual-stack network this reaches loopback.
            assertThat(AddressPolicy.isPermitted(at("64:ff9b::7f00:1"))).isFalse();
        }
    }

    @Nested
    @DisplayName("IPv4-in-IPv6 bypasses")
    class MappedAddresses {

        @Test
        @DisplayName("::ffff:127.0.0.1 is denied — loopback wearing an IPv6 shape")
        void ipv4MappedLoopbackIsDenied() {
            assertThat(AddressPolicy.isPermitted(at("::ffff:127.0.0.1"))).isFalse();
        }

        @Test
        void ipv4MappedMetadataIsDenied() {
            assertThat(AddressPolicy.isPermitted(at("::ffff:169.254.169.254"))).isFalse();
        }

        @Test
        @DisplayName("a 16-byte mapped address built by hand is unwrapped, not just the literal form")
        void mappedFormIsUnwrappedFromRawBytes() throws UnknownHostException {
            // Java normalises the ::ffff: literal to an Inet4Address, so the test above does not
            // actually exercise the unwrapping path. This one does: it constructs the 16-byte mapped
            // form directly, which is what a resolver can hand back.
            byte[] mapped = new byte[16];
            mapped[10] = (byte) 0xFF;
            mapped[11] = (byte) 0xFF;
            mapped[12] = 127;
            mapped[13] = 0;
            mapped[14] = 0;
            mapped[15] = 1;
            InetAddress address = InetAddress.getByAddress(mapped);

            assertThat(AddressPolicy.isPermitted(address)).isFalse();
            assertThat(AddressPolicy.describe(address)).get().asString().contains("loopback");
        }

        @Test
        @DisplayName("the IPv4-compatible form ::127.0.0.1 is denied too")
        void ipv4CompatibleIsDenied() throws UnknownHostException {
            // RFC 4291 2.5.5.1. Not normalised by Java at all, so without explicit unwrapping this
            // would be classified as an ordinary global IPv6 address and allowed.
            byte[] compatible = new byte[16];
            compatible[12] = 127;
            compatible[15] = 1;
            assertThat(AddressPolicy.isPermitted(InetAddress.getByAddress(compatible))).isFalse();
        }
    }

    @Nested
    @DisplayName("ordinary public addresses are permitted")
    class Permitted {

        @ParameterizedTest
        @ValueSource(strings = {
                "1.1.1.1", "8.8.8.8", "93.184.216.34", "13.32.0.1",
                "172.32.0.1", "192.169.0.1", "100.128.0.1", "126.0.0.1", "128.0.0.1",
                "2606:4700:4700::1111", "2a00:1450:4001::1",
        })
        void publicAddressesArePermitted(String literal) {
            assertThat(AddressPolicy.isPermitted(at(literal)))
                    .as("%s must be permitted", literal)
                    .isTrue();
            assertThat(AddressPolicy.describe(at(literal))).isEmpty();
        }

        @Test
        @DisplayName("the addresses immediately outside each private range are permitted")
        void boundariesAreExact() {
            // An off-by-one in a CIDR mask is invisible in the middle of a range and shows up only here.
            // 172.16/12 ends at 172.31.255.255, so 172.32.0.0 is public.
            assertThat(AddressPolicy.isPermitted(at("172.15.255.255"))).isTrue();
            assertThat(AddressPolicy.isPermitted(at("172.16.0.0"))).isFalse();
            assertThat(AddressPolicy.isPermitted(at("172.31.255.255"))).isFalse();
            assertThat(AddressPolicy.isPermitted(at("172.32.0.0"))).isTrue();

            // 100.64/10 ends at 100.127.255.255.
            assertThat(AddressPolicy.isPermitted(at("100.63.255.255"))).isTrue();
            assertThat(AddressPolicy.isPermitted(at("100.64.0.0"))).isFalse();
            assertThat(AddressPolicy.isPermitted(at("100.127.255.255"))).isFalse();
            assertThat(AddressPolicy.isPermitted(at("100.128.0.0"))).isTrue();

            // 169.254/16.
            assertThat(AddressPolicy.isPermitted(at("169.253.255.255"))).isTrue();
            assertThat(AddressPolicy.isPermitted(at("169.255.0.0"))).isTrue();
        }
    }

    @Nested
    @DisplayName("fail-closed")
    class FailClosed {

        @Test
        void nullIsDenied() {
            // An SSRF guard that allows what it cannot classify is not a guard.
            assertThat(AddressPolicy.isPermitted(null)).isFalse();
            assertThat(AddressPolicy.describe(null)).isPresent();
        }

        @Test
        @DisplayName("a denial reason names the range and never a hostname")
        void reasonsAreSafeToLog() {
            // Hostnames come from user-supplied content, so they must not be interpolated into a
            // message that will be logged.
            assertThat(AddressPolicy.describe(at("10.1.2.3")))
                    .get().asString()
                    .contains("private")
                    .contains("10.0.0.0/8");
        }
    }
}
