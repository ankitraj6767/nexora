package com.nexora.platform.http;

import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.util.List;
import java.util.Optional;

/**
 * Decides whether an IP address may be connected to by {@link SafeHttpClient}.
 *
 * <h2>Deny by range, not by name</h2>
 * The whole point of SSRF defence is that the <em>hostname</em> tells you nothing. {@code
 * internal.example.com} can resolve to a public address and {@code totally-public.example.com} can
 * resolve to {@code 169.254.169.254}. So nothing here looks at names; it classifies the address the
 * resolver actually returned.
 *
 * <h2>Why an explicit CIDR table rather than the JDK's helpers</h2>
 * {@link InetAddress} offers {@code isLoopbackAddress}, {@code isSiteLocalAddress},
 * {@code isLinkLocalAddress} and friends, and they are not sufficient:
 *
 * <ul>
 *   <li>{@code Inet6Address.isSiteLocalAddress()} tests {@code fec0::/10}, which was deprecated by
 *       RFC 3879. Real IPv6 private space is {@code fc00::/7}, and the JDK method returns
 *       {@code false} for it — so relying on it leaves every unique-local address reachable.</li>
 *   <li>There is no helper for {@code 100.64.0.0/10}. Carrier-grade NAT space is where a cloud
 *       provider's own internal services often live.</li>
 *   <li>There is no helper for NAT64 ({@code 64:ff9b::/96}), which is a direct route to an IPv4
 *       address — including a loopback one — on a dual-stack network.</li>
 * </ul>
 *
 * <p>So the table below is the authority, and the JDK helpers are used only as a cheap first pass.
 *
 * <h2>The address that matters most</h2>
 * {@code 169.254.169.254}. On AWS, GCP and Azure that is the instance metadata service, and on a
 * pre-IMDSv2 instance a single unauthenticated GET returns role credentials. It is inside
 * {@code 169.254.0.0/16}, which is blocked as link-local, and it is called out in
 * {@link #describe(InetAddress)} so that a refusal in a log says why rather than just "blocked".
 */
public final class AddressPolicy {

    /**
     * Ranges that may never be connected to.
     *
     * <p>Ordered roughly by how likely each is to be the target of an attempt rather than by numeric
     * value, so the common cases are matched first and a reader sees the important ones at the top.
     */
    private static final List<Cidr> DENIED = List.of(
            // ---- IPv4: the ones an SSRF is actually aiming at
            Cidr.of("169.254.0.0/16", "link-local, includes the 169.254.169.254 cloud metadata service"),
            Cidr.of("127.0.0.0/8", "loopback"),
            Cidr.of("10.0.0.0/8", "private"),
            Cidr.of("172.16.0.0/12", "private"),
            Cidr.of("192.168.0.0/16", "private"),
            Cidr.of("100.64.0.0/10", "carrier-grade NAT, commonly used for provider-internal services"),

            // ---- IPv4: special-purpose space with no business being fetched
            Cidr.of("0.0.0.0/8", "this-network; 0.0.0.0 itself is a route to localhost on Linux"),
            Cidr.of("192.0.0.0/24", "IETF protocol assignments"),
            Cidr.of("192.0.2.0/24", "TEST-NET-1"),
            Cidr.of("198.51.100.0/24", "TEST-NET-2"),
            Cidr.of("203.0.113.0/24", "TEST-NET-3"),
            Cidr.of("192.88.99.0/24", "deprecated 6to4 relay anycast"),
            Cidr.of("198.18.0.0/15", "benchmarking"),
            Cidr.of("224.0.0.0/4", "multicast"),
            Cidr.of("240.0.0.0/4", "reserved"),
            Cidr.of("255.255.255.255/32", "broadcast"),

            // ---- IPv6
            Cidr.of("::/128", "unspecified"),
            Cidr.of("::1/128", "loopback"),
            Cidr.of("fc00::/7", "unique local — the JDK's isSiteLocalAddress does NOT cover this"),
            Cidr.of("fe80::/10", "link-local"),
            Cidr.of("ff00::/8", "multicast"),
            Cidr.of("64:ff9b::/96", "NAT64 — embeds an IPv4 address, so it is a route to IPv4 space"),
            Cidr.of("100::/64", "discard-only"),
            Cidr.of("2001:db8::/32", "documentation"),
            Cidr.of("2002::/16", "6to4"));

    private AddressPolicy() {
    }

    /**
     * Whether the address may be connected to.
     *
     * <p>Fail-closed: an address this cannot classify — an unexpected length, a null — is denied. An
     * SSRF guard that allows what it does not understand is not a guard.
     */
    public static boolean isPermitted(InetAddress address) {
        return describe(address).isEmpty();
    }

    /**
     * The reason an address is denied, or empty when it is permitted.
     *
     * <p>Returns a reason rather than a boolean so that a refusal can be logged usefully. The reason
     * describes the <em>range</em> and never the hostname that resolved to it, because the hostname can
     * come from user-supplied content.
     */
    public static Optional<String> describe(InetAddress address) {
        if (address == null) {
            return Optional.of("address could not be resolved");
        }

        // IPv4-mapped and IPv4-compatible IPv6 addresses are the classic bypass: ::ffff:127.0.0.1 is
        // loopback wearing an IPv6 shape, and a naive v6-only check waves it through. Unwrap first and
        // classify the address that traffic will actually reach.
        InetAddress effective = unwrapIpv4(address).orElse(address);

        byte[] bytes = effective.getAddress();
        if (bytes == null || (bytes.length != 4 && bytes.length != 16)) {
            return Optional.of("address has an unrecognised length");
        }

        for (Cidr cidr : DENIED) {
            if (cidr.contains(bytes)) {
                return Optional.of(cidr.reason() + " (" + cidr.notation() + ")");
            }
        }
        return Optional.empty();
    }

    /**
     * Extracts the embedded IPv4 address from an IPv4-mapped or IPv4-compatible IPv6 address.
     *
     * <p>Java normalises {@code ::ffff:a.b.c.d} to an {@link Inet4Address} when it parses a literal,
     * which is why this looks redundant — but a resolver can return a genuine 16-byte
     * {@link Inet6Address} in mapped form, and {@code ::a.b.c.d} (IPv4-compatible, RFC 4291 §2.5.5.1)
     * is not normalised at all. Both are handled here so the caller never has to know which shape it got.
     */
    private static Optional<InetAddress> unwrapIpv4(InetAddress address) {
        if (!(address instanceof Inet6Address)) {
            return Optional.empty();
        }
        byte[] bytes = address.getAddress();
        if (bytes.length != 16) {
            return Optional.empty();
        }
        for (int i = 0; i < 10; i++) {
            if (bytes[i] != 0) {
                return Optional.empty();
            }
        }
        boolean mapped = (bytes[10] & 0xFF) == 0xFF && (bytes[11] & 0xFF) == 0xFF;
        boolean compatible = bytes[10] == 0 && bytes[11] == 0;
        if (!mapped && !compatible) {
            return Optional.empty();
        }
        byte[] v4 = new byte[] {bytes[12], bytes[13], bytes[14], bytes[15]};
        try {
            // getByAddress with a 4-byte array never performs a lookup, so this cannot hit the network.
            return Optional.of(InetAddress.getByAddress(v4));
        } catch (java.net.UnknownHostException e) {
            // Unreachable for a 4-byte array, but a denial is the right answer if it ever happened.
            return Optional.empty();
        }
    }

    /** A CIDR block, matched on raw bytes so IPv4 and IPv6 share one implementation. */
    private record Cidr(byte[] network, int prefixBits, String reason, String notation) {

        static Cidr of(String notation, String reason) {
            int slash = notation.indexOf('/');
            String host = notation.substring(0, slash);
            int prefixBits = Integer.parseInt(notation.substring(slash + 1));
            byte[] network;
            try {
                // A literal, so this is parsing rather than resolution — no DNS, no network.
                network = InetAddress.getByName(host).getAddress();
            } catch (java.net.UnknownHostException e) {
                // The table is a compile-time constant. A bad entry is a programming error and must
                // stop the process at class initialisation rather than silently drop a denied range.
                throw new ExceptionInInitializerError("Bad CIDR in AddressPolicy: " + notation);
            }
            if (prefixBits < 0 || prefixBits > network.length * 8) {
                throw new ExceptionInInitializerError("Bad prefix in AddressPolicy: " + notation);
            }
            return new Cidr(network, prefixBits, reason, notation);
        }

        boolean contains(byte[] candidate) {
            // Families never match each other. An IPv4 candidate against an IPv6 range is not a
            // near-miss, it is a different address space.
            if (candidate.length != network.length) {
                return false;
            }
            int fullBytes = prefixBits / 8;
            for (int i = 0; i < fullBytes; i++) {
                if (candidate[i] != network[i]) {
                    return false;
                }
            }
            int remainingBits = prefixBits % 8;
            if (remainingBits == 0) {
                return true;
            }
            int mask = 0xFF << (8 - remainingBits);
            return (candidate[fullBytes] & mask) == (network[fullBytes] & mask);
        }
    }
}
