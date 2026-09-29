package com.nexora.platform.http;

import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * The only way anything in Nexora fetches a URL that a user or an operator supplied.
 *
 * <h2>What this is for</h2>
 * Link previews, {@code /.well-known} lookups, an outbound webhook, an OAuth provider's JWKS. Every one
 * of those takes a URL from somewhere less trusted than our own code and turns it into an outbound
 * request from inside the VPC — which is the definition of a server-side request forgery primitive.
 * Nothing should call {@link HttpClient} directly for such a URL.
 *
 * <h2>The controls, and the order they run in</h2>
 * <ol>
 *   <li><b>Scheme.</b> {@code https} only by default. {@code file:}, {@code gopher:}, {@code ftp:} and
 *       friends are refused outright — {@code file:///etc/passwd} is the cheapest SSRF there is.</li>
 *   <li><b>No credentials in the URL.</b> {@code https://user:pass@host} is refused, because the
 *       userinfo would be sent to whatever the host turns out to be, and it is a common way to smuggle
 *       a confusing authority past a naive parser.</li>
 *   <li><b>Port.</b> An allow-list. Without it, a public IP on port 6379 is a Redis instance.</li>
 *   <li><b>Resolution.</b> Every address the name resolves to is checked against
 *       {@link AddressPolicy} — <em>every</em> one, not the first. A name with an A record for a public
 *       address and a second for {@code 127.0.0.1} must be refused, and taking the first answer is a
 *       coin flip.</li>
 *   <li><b>Redirects, manually.</b> The JDK client's own following is switched off and each hop is put
 *       back through steps 1–4. This is where most real SSRF chains live: the first URL is a public
 *       shortener and the {@code Location} points at the metadata service.</li>
 *   <li><b>Size and time.</b> The body is read through a hard byte ceiling and the whole exchange has a
 *       timeout, so a slow-loris or an endless stream cannot pin a worker.</li>
 * </ol>
 *
 * <h2>What this does NOT do, stated plainly</h2>
 * It does <b>not</b> defeat a determined DNS-rebinding attacker, and it must not be described as
 * doing so.
 *
 * <p>Genuine resolve-then-pin means checking the address and then connecting to <em>that address</em>,
 * so nothing can change underneath. The JDK's {@link HttpClient} owns its own resolution and exposes no
 * hook to supply a resolved address, so between our check and its connect there is a second lookup we do
 * not control. Closing that gap in pure Java means either connecting to the IP literal and overriding
 * the {@code Host} header — which the JDK forbids without the {@code jdk.httpclient.allowRestrictedHeaders}
 * system property, a process-wide change to make one call site safer — or writing HTTP/1.1 over a raw
 * {@link javax.net.ssl.SSLSocket}, including certificate and hostname verification, which is a much
 * larger and more dangerous piece of code than the one it replaces.
 *
 * <p>So the residual risk is accepted and mitigated elsewhere, deliberately:
 * <ul>
 *   <li>The window is small. Resolution happens immediately before the request, so an attacker has to
 *       win a sub-millisecond race, repeatedly, with a TTL short enough to be suspicious in itself.</li>
 *   <li>The real control is the network, not this class. Egress from the task's security group is
 *       restricted, and the metadata service is reachable only via IMDSv2 with a hop limit of 1 — see
 *       {@code infrastructure/terraform} and {@code docs/security/THREAT_MODEL.md} T-11. An application
 *       -layer address check is defence in depth on top of that, and is not a substitute for it.</li>
 * </ul>
 *
 * <p>Written out at this length because the alternative is a class named {@code SafeHttpClient} that
 * somebody reasonably assumes has already solved this.
 */
public final class SafeHttpClient {

    private static final Logger log = LoggerFactory.getLogger(SafeHttpClient.class);

    /** Hard ceiling on a response body. A link preview needs the {@code <head>}, not a disk image. */
    private static final int MAX_RESPONSE_BYTES = 512 * 1024;

    /** Redirect hops. Three is enough for legitimate shorteners and far short of a loop. */
    private static final int MAX_REDIRECTS = 3;

    private static final Set<Integer> REDIRECT_STATUSES = Set.of(301, 302, 303, 307, 308);

    private final HttpClient client;
    private final MeterRegistry meterRegistry;
    private final Settings settings;

    /**
     * Tunables, with defaults chosen for the link-preview case.
     *
     * @param allowPlainHttp whether {@code http://} is permitted. Default false. Turning this on is a
     *                       decision about a specific integration, not a convenience — plain HTTP means
     *                       the response can be rewritten by anything on the path
     * @param allowedPorts   ports that may be connected to
     * @param requestTimeout applies to the whole exchange, per hop
     */
    public record Settings(boolean allowPlainHttp, Set<Integer> allowedPorts, Duration requestTimeout) {

        public static Settings defaults() {
            return new Settings(false, Set.of(443), Duration.ofSeconds(5));
        }

        /** For an integration that genuinely requires plain HTTP, such as a local development stub. */
        public static Settings allowingPlainHttp() {
            return new Settings(true, Set.of(80, 443, 8080), Duration.ofSeconds(5));
        }

        public Settings {
            if (allowedPorts == null || allowedPorts.isEmpty()) {
                throw new IllegalArgumentException("allowedPorts must not be empty");
            }
            if (requestTimeout == null || requestTimeout.isNegative() || requestTimeout.isZero()) {
                throw new IllegalArgumentException("requestTimeout must be positive");
            }
            allowedPorts = Set.copyOf(allowedPorts);
        }
    }

    public SafeHttpClient(MeterRegistry meterRegistry, Settings settings) {
        this(defaultClient(settings), meterRegistry, settings);
    }

    /** Visible for tests, which supply a client pointed at a local stub. */
    SafeHttpClient(HttpClient client, MeterRegistry meterRegistry, Settings settings) {
        this.client = client;
        this.meterRegistry = meterRegistry;
        this.settings = settings;
    }

    private static HttpClient defaultClient(Settings settings) {
        return HttpClient.newBuilder()
                // NEVER. Redirect following is done by this class so each hop is re-validated; letting
                // the JDK follow them would mean the only URL we checked is the one that redirected.
                .followRedirects(HttpClient.Redirect.NEVER)
                .connectTimeout(settings.requestTimeout())
                .build();
    }

    /**
     * Fetches a URL as text.
     *
     * @return the body, or empty when the response was not a 2xx
     * @throws BlockedRequestException when the URL, or any redirect target, fails a control
     * @throws IOException on a transport failure
     */
    public Optional<String> getText(String url) throws IOException, InterruptedException {
        return getText(url, Map.of());
    }

    /**
     * Fetches a URL as text, with extra request headers.
     *
     * <p>For an integration whose API needs one — the Pwned Passwords range API's {@code Add-Padding}, for
     * instance. A supplied {@code User-Agent} replaces the default. {@code Accept-Encoding} cannot be set: the
     * byte ceiling assumes an identity-encoded body.
     *
     * @param headers sent on every hop, including redirects
     */
    public Optional<String> getText(String url, Map<String, String> headers) throws IOException, InterruptedException {
        Map<String, String> extra = headers == null ? Map.of() : headers;
        String userAgent = "Nexora-LinkPreview/1.0";
        for (Map.Entry<String, String> header : extra.entrySet()) {
            if ("accept-encoding".equalsIgnoreCase(header.getKey())) {
                throw new IllegalArgumentException("Accept-Encoding is fixed to identity");
            }
            if ("user-agent".equalsIgnoreCase(header.getKey())) {
                userAgent = header.getValue();
            }
        }
        URI current = parse(url);
        Set<URI> visited = new java.util.LinkedHashSet<>();

        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!visited.add(current)) {
                throw new BlockedRequestException("redirect loop", "the redirect chain revisits a URL");
            }
            validate(current);

            HttpRequest.Builder request = HttpRequest.newBuilder(current)
                    .GET()
                    .timeout(settings.requestTimeout())
                    // Identity encoding. A gzip body would let a small response expand past the
                    // byte ceiling after it had already been accepted.
                    .header("Accept-Encoding", "identity")
                    .header("User-Agent", userAgent);
            extra.forEach((name, value) -> {
                if (!"user-agent".equalsIgnoreCase(name)) {
                    request.header(name, value);
                }
            });
            HttpResponse<InputStream> response = client.send(
                    request.build(), HttpResponse.BodyHandlers.ofInputStream());

            if (REDIRECT_STATUSES.contains(response.statusCode())) {
                current = redirectTarget(current, response);
                continue;
            }

            count("completed", String.valueOf(response.statusCode() / 100) + "xx");
            if (response.statusCode() / 100 != 2) {
                drain(response);
                return Optional.empty();
            }
            return Optional.of(readBounded(response));
        }

        throw new BlockedRequestException("too many redirects",
                "more than " + MAX_REDIRECTS + " redirects");
    }

    /**
     * POSTs a JSON body to an operator-configured API endpoint and reads the response as text.
     *
     * <p>For a third-party API that only accepts POST (a translation provider, for instance). The URL is run through
     * every control {@link #getText} applies — scheme, userinfo, port, every resolved address — and the response is
     * read through the same byte ceiling. Two differences, both deliberate:
     * <ul>
     *   <li><b>Redirects are not followed.</b> Re-sending a body to wherever a {@code Location} points is how a
     *       request carrying an API key ends up somewhere else; a redirect is answered as a non-2xx.</li>
     *   <li><b>Headers are the caller's.</b> An API key belongs in a header rather than the URL, so it cannot end up
     *       in a log line that prints the URL. {@code Accept-Encoding} cannot be set, as for {@link #getText}.</li>
     * </ul>
     *
     * @return the body, or empty when the response was not a 2xx (including a redirect)
     * @throws BlockedRequestException when the URL fails a control
     * @throws IOException on a transport failure
     */
    public Optional<String> postJson(String url, Map<String, String> headers, String jsonBody)
            throws IOException, InterruptedException {
        java.util.Objects.requireNonNull(jsonBody, "jsonBody");
        Map<String, String> extra = headers == null ? Map.of() : headers;
        String userAgent = "Nexora-Api/1.0";
        for (Map.Entry<String, String> header : extra.entrySet()) {
            if ("accept-encoding".equalsIgnoreCase(header.getKey())) {
                throw new IllegalArgumentException("Accept-Encoding is fixed to identity");
            }
            if ("user-agent".equalsIgnoreCase(header.getKey())) {
                userAgent = header.getValue();
            }
        }
        URI target = parse(url);
        validate(target);

        HttpRequest.Builder request = HttpRequest.newBuilder(target)
                .POST(HttpRequest.BodyPublishers.ofString(jsonBody, StandardCharsets.UTF_8))
                .timeout(settings.requestTimeout())
                .header("Accept-Encoding", "identity")
                .header("Content-Type", "application/json; charset=UTF-8")
                .header("Accept", "application/json")
                .header("User-Agent", userAgent);
        extra.forEach((name, value) -> {
            if (!"user-agent".equalsIgnoreCase(name) && !"content-type".equalsIgnoreCase(name)) {
                request.header(name, value);
            }
        });
        HttpResponse<InputStream> response = client.send(request.build(), HttpResponse.BodyHandlers.ofInputStream());

        count("completed", String.valueOf(response.statusCode() / 100) + "xx");
        if (response.statusCode() / 100 != 2) {
            drain(response);
            return Optional.empty();
        }
        return Optional.of(readBounded(response));
    }

    /**
     * A binary body and the type the server declared for it.
     *
     * @param contentType the declared {@code Content-Type}, parameters stripped and lower-cased
     */
    public record FetchedBytes(byte[] bytes, String contentType) {
        /** Never prints the bytes. */
        @Override
        public String toString() {
            return "FetchedBytes[%d bytes, %s]".formatted(bytes == null ? 0 : bytes.length, contentType);
        }
    }

    /**
     * Fetches a binary body from a host allow-list — for importing a file from a known CDN, never for a URL a
     * user typed.
     *
     * <p>Every control {@link #getText} applies, plus three that a binary import needs:
     * <ul>
     *   <li><b>Host allow-list, on every hop.</b> {@code hostAllowed} is asked about the original host and about
     *       each redirect target <em>before</em> resolution, so a CDN that redirects anywhere else is refused
     *       rather than followed. A public host is not enough here: the caller is vouching for where the bytes
     *       come from, and the SSRF address check only says where they do not.</li>
     *   <li><b>Declared type.</b> The response's {@code Content-Type} must be one of {@code contentTypes}. The
     *       caller must still sniff the bytes — a declared type is the server's claim, not a fact.</li>
     *   <li><b>A caller-chosen ceiling</b>, enforced on the declared length and while streaming, refusing rather
     *       than truncating, like the text ceiling.</li>
     * </ul>
     *
     * @return the body, or empty when the response was not a 2xx
     * @throws BlockedRequestException when the URL or any redirect target fails a control, the host is not
     *         allowed, the type is not accepted, or the body is over {@code maxBytes}
     */
    public Optional<FetchedBytes> getBytes(String url,
                                           long maxBytes,
                                           java.util.function.Predicate<String> hostAllowed,
                                           Set<String> contentTypes) throws IOException, InterruptedException {
        if (maxBytes <= 0) {
            throw new IllegalArgumentException("maxBytes must be positive");
        }
        java.util.Objects.requireNonNull(hostAllowed, "hostAllowed");
        java.util.Objects.requireNonNull(contentTypes, "contentTypes");
        URI current = parse(url);
        Set<URI> visited = new java.util.LinkedHashSet<>();

        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (!visited.add(current)) {
                throw new BlockedRequestException("redirect loop", "the redirect chain revisits a URL");
            }
            String host = current.getHost() == null ? "" : current.getHost().toLowerCase(Locale.ROOT);
            if (!hostAllowed.test(host)) {
                // Checked before validate(), so a disallowed host is not even resolved.
                refuse("host-not-allowed", "the host is not on this caller's allow-list");
            }
            validate(current);

            HttpRequest request = HttpRequest.newBuilder(current)
                    .GET()
                    .timeout(settings.requestTimeout())
                    .header("Accept-Encoding", "identity")
                    .header("User-Agent", "Nexora-Import/1.0")
                    .build();
            HttpResponse<InputStream> response = client.send(request, HttpResponse.BodyHandlers.ofInputStream());

            if (REDIRECT_STATUSES.contains(response.statusCode())) {
                current = redirectTarget(current, response);
                continue;
            }

            count("completed", String.valueOf(response.statusCode() / 100) + "xx");
            if (response.statusCode() / 100 != 2) {
                drain(response);
                return Optional.empty();
            }
            String declared = response.headers().firstValue("Content-Type").orElse("");
            int semicolon = declared.indexOf(';');
            String type = (semicolon < 0 ? declared : declared.substring(0, semicolon))
                    .strip().toLowerCase(Locale.ROOT);
            if (!contentTypes.contains(type)) {
                drain(response);
                refuse("content-type", "the response type is not one this caller accepts");
            }
            return Optional.of(new FetchedBytes(readBoundedBytes(response, maxBytes), type));
        }

        throw new BlockedRequestException("too many redirects",
                "more than " + MAX_REDIRECTS + " redirects");
    }

    private byte[] readBoundedBytes(HttpResponse<InputStream> response, long maxBytes) throws IOException {
        Optional<String> declared = response.headers().firstValue("Content-Length");
        if (declared.isPresent()) {
            try {
                if (Long.parseLong(declared.get()) > maxBytes) {
                    drain(response);
                    refuse("too-large", "the declared body exceeds " + maxBytes + " bytes");
                }
            } catch (NumberFormatException e) {
                log.debug("Ignoring an unparseable Content-Length");
            }
        }
        try (InputStream stream = response.body()) {
            byte[] buffer = new byte[8192];
            java.io.ByteArrayOutputStream collected = new java.io.ByteArrayOutputStream();
            int read;
            while ((read = stream.read(buffer)) != -1) {
                if ((long) collected.size() + read > maxBytes) {
                    refuse("too-large", "the body exceeded " + maxBytes + " bytes while reading");
                }
                collected.write(buffer, 0, read);
            }
            return collected.toByteArray();
        }
    }

    private URI redirectTarget(URI from, HttpResponse<InputStream> response) {
        drain(response);
        String location = response.headers().firstValue("Location")
                .orElseThrow(() -> new BlockedRequestException("redirect without a target",
                        "a " + response.statusCode() + " carried no Location header"));
        try {
            // Resolved against the current URI, because Location may be relative. Doing this by string
            // concatenation is how a "relative" path that starts with // becomes a different host.
            return from.resolve(location);
        } catch (IllegalArgumentException e) {
            throw new BlockedRequestException("unparseable redirect", "the Location header is not a URI");
        }
    }

    /** Parses and normalises, refusing anything that is not an absolute hierarchical URI. */
    private static URI parse(String url) {
        if (url == null || url.isBlank()) {
            throw new BlockedRequestException("empty url", "no URL was supplied");
        }
        if (url.length() > 2048) {
            throw new BlockedRequestException("url too long", "the URL exceeds 2048 characters");
        }
        URI uri;
        try {
            uri = new URI(url.trim());
        } catch (URISyntaxException e) {
            throw new BlockedRequestException("unparseable url", "the URL is not a valid URI");
        }
        if (!uri.isAbsolute() || uri.isOpaque()) {
            // Opaque catches mailto: and similar, where there is no authority to check at all.
            throw new BlockedRequestException("relative or opaque url",
                    "the URL must be absolute and hierarchical");
        }
        return uri;
    }

    /**
     * Runs every control against one URI.
     *
     * <p>Called for the original URL <em>and</em> for each redirect target, which is the only reason
     * the redirect handling above is manual.
     */
    private void validate(URI uri) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        boolean schemeAllowed = "https".equals(scheme) || (settings.allowPlainHttp() && "http".equals(scheme));
        if (!schemeAllowed) {
            refuse("scheme", "scheme '" + scheme + "' is not allowed");
        }

        if (uri.getRawUserInfo() != null) {
            // The credentials would be sent to whatever the host resolves to, and an authority
            // containing '@' is a standard way to make a URL look like it points somewhere it does not.
            refuse("userinfo", "the URL carries credentials in its authority");
        }

        String host = uri.getHost();
        if (host == null || host.isBlank()) {
            // Null host with a non-null authority is the malformed-authority case, e.g. http://a@@b/.
            refuse("host", "the URL has no parseable host");
        }

        int port = uri.getPort() == -1 ? ("https".equals(scheme) ? 443 : 80) : uri.getPort();
        if (!settings.allowedPorts().contains(port)) {
            refuse("port", "port " + port + " is not allowed");
        }

        InetAddress[] resolved;
        try {
            resolved = InetAddress.getAllByName(host);
        } catch (UnknownHostException e) {
            refuse("unresolvable", "the host does not resolve");
            return;
        }
        if (resolved.length == 0) {
            refuse("unresolvable", "the host resolved to no addresses");
        }

        // EVERY address, not the first. A name with one public and one loopback record is a deliberate
        // bypass, and which one getAllByName returns first is not something we control.
        for (InetAddress address : resolved) {
            Optional<String> denial = AddressPolicy.describe(address);
            if (denial.isPresent()) {
                // The reason names the range, never the host. Hosts come from user content.
                refuse("blocked-address", "resolves to a blocked range: " + denial.get());
            }
        }
    }

    private void refuse(String reason, String detail) {
        count("refused", reason);
        log.warn("Outbound fetch refused ({}): {}", reason, detail);
        throw new BlockedRequestException(reason, detail);
    }

    /**
     * Reads the body, stopping hard at the ceiling.
     *
     * <p>Refuses rather than truncating. A truncated HTML document parses to something that looks like a
     * valid but different page, and a caller extracting Open Graph tags from it would take metadata from
     * an arbitrary cut-off point as though it were the whole document.
     */
    private String readBounded(HttpResponse<InputStream> response) throws IOException {
        Optional<String> declared = response.headers().firstValue("Content-Length");
        if (declared.isPresent()) {
            try {
                if (Long.parseLong(declared.get()) > MAX_RESPONSE_BYTES) {
                    drain(response);
                    refuse("too-large", "the declared body exceeds " + MAX_RESPONSE_BYTES + " bytes");
                }
            } catch (NumberFormatException e) {
                // A lying or malformed Content-Length is not fatal; the streaming ceiling below is the
                // control that actually holds.
                log.debug("Ignoring an unparseable Content-Length");
            }
        }

        try (InputStream stream = response.body()) {
            byte[] buffer = new byte[8192];
            java.io.ByteArrayOutputStream collected = new java.io.ByteArrayOutputStream();
            int read;
            while ((read = stream.read(buffer)) != -1) {
                if (collected.size() + read > MAX_RESPONSE_BYTES) {
                    refuse("too-large", "the body exceeded " + MAX_RESPONSE_BYTES + " bytes while reading");
                }
                collected.write(buffer, 0, read);
            }
            // Charset is deliberately fixed rather than taken from Content-Type: a caller-controlled
            // charset name is another parser to get wrong, and every consumer here wants UTF-8 text.
            return collected.toString(StandardCharsets.UTF_8);
        }
    }

    /** Closes a body we are not going to read, so the connection can be reused rather than leaked. */
    private static void drain(HttpResponse<InputStream> response) {
        try (InputStream stream = response.body()) {
            stream.readAllBytes();
        } catch (IOException e) {
            log.debug("Could not drain a discarded response body: {}", e.getMessage());
        }
    }

    private void count(String outcome, String reason) {
        meterRegistry.counter("nexora_outbound_fetch_total", "outcome", outcome, "reason", reason)
                .increment();
    }

    /** Thrown when a URL, or a redirect target, fails a control. Never carries the response body. */
    public static final class BlockedRequestException extends RuntimeException {
        private static final long serialVersionUID = 1L;

        private final String reason;

        BlockedRequestException(String reason, String detail) {
            super("Outbound fetch refused (" + reason + "): " + detail);
            this.reason = reason;
        }

        /** A short, stable token for metrics and tests. */
        public String reason() {
            return reason;
        }
    }

    /** The ports and schemes in force, for a startup log line. */
    public List<String> describeSettings() {
        return List.of(
                "schemes=" + (settings.allowPlainHttp() ? "http,https" : "https"),
                "ports=" + settings.allowedPorts(),
                "timeout=" + settings.requestTimeout(),
                "maxRedirects=" + MAX_REDIRECTS,
                "maxBytes=" + MAX_RESPONSE_BYTES);
    }
}
