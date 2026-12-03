package com.nexora.platform.idempotency;

import com.nexora.platform.web.RequestContext;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletRequestWrapper;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.jspecify.annotations.NonNull;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.util.ContentCachingResponseWrapper;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Set;

/**
 * Buffers the request and response bodies for requests that ask to be idempotent.
 *
 * <h2>Why a filter is unavoidable here</h2>
 * {@link IdempotencyInterceptor} needs two things a plain interceptor cannot have.
 *
 * <p><b>The request body, before the handler runs.</b> {@code preHandle} executes before
 * {@code @RequestBody} argument resolution, so reading the input stream there consumes it and the
 * controller receives an empty body. The fingerprint that distinguishes a genuine retry from a reused key
 * is computed over that body, so it has to be readable twice — which means buffering it before Spring MVC
 * is reached.
 *
 * <p><b>The response body, after the handler runs.</b> {@link IdempotencyStore#complete} stores the
 * response so a later retry can be replayed, and by {@code afterCompletion} the bytes have already gone to
 * the client. {@link ContentCachingResponseWrapper} keeps a copy.
 *
 * <p>Note that Spring's own {@code ContentCachingRequestWrapper} does <em>not</em> solve the first
 * problem: it caches bytes as they are read by something downstream, so in {@code preHandle} its buffer is
 * still empty. Hence the eager wrapper below.
 *
 * <h2>Scope, deliberately narrow</h2>
 * This wraps nothing unless the request both carries an {@code Idempotency-Key} and uses a method that has
 * a body worth fingerprinting. Every other request — which is nearly all of them, including every feed
 * read — passes through untouched, so this costs nothing on the hot path.
 *
 * <p>Requests without a usable {@code Content-Length}, or larger than {@link #MAX_BUFFERED_BYTES}, are
 * also passed through unwrapped. That means the interceptor will skip them, which is the honest outcome:
 * an unbounded buffer here would let a caller choose how much heap each request costs, and silently
 * truncating a body would produce a fingerprint that does not describe the request. A large upload does
 * not need this anyway — media goes straight to object storage under a signature that is already pinned to
 * its exact length.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 10)
public class IdempotencyBuffering extends OncePerRequestFilter {

    private static final Logger log = LoggerFactory.getLogger(IdempotencyBuffering.class);

    /**
     * Request attribute holding the buffered request body, set only when this filter wrapped the request.
     *
     * <p>The interceptor reads the body from here rather than calling {@code getInputStream} itself, so
     * there is exactly one place that decides whether a body was captured.
     */
    public static final String BODY_ATTRIBUTE = "nexora.idempotency.body";

    /**
     * 256 KiB. Comfortably above any JSON request this API accepts — the largest is a post with a poll and
     * a mention list — and far below anything that would matter for heap.
     */
    static final int MAX_BUFFERED_BYTES = 256 * 1024;

    /**
     * Methods whose bodies are fingerprinted.
     *
     * <p>{@code DELETE} is included even though it rarely carries a body: a repeated delete is exactly the
     * kind of double-tap idempotency exists for, and the fingerprint simply covers an empty body.
     */
    private static final Set<String> BUFFERED_METHODS = Set.of("POST", "PUT", "PATCH", "DELETE");

    @Override
    protected void doFilterInternal(@NonNull HttpServletRequest request,
                                    @NonNull HttpServletResponse response,
                                    @NonNull FilterChain chain)
            throws ServletException, IOException {

        if (!shouldBuffer(request)) {
            chain.doFilter(request, response);
            return;
        }

        byte[] body;
        try {
            body = request.getInputStream().readAllBytes();
        } catch (IOException e) {
            // The body could not be read at all, so there is nothing to fingerprint and nothing to hand the
            // controller either. Let the container's own handling produce the error.
            throw e;
        }

        if (body.length > MAX_BUFFERED_BYTES) {
            // Content-Length lied, or the request was chunked and larger than advertised. The stream is
            // already consumed, so the body still has to be served downstream — but idempotency is skipped
            // by leaving the attribute unset.
            log.debug("Idempotency skipped: body of {} bytes exceeds the {} byte buffer",
                    body.length, MAX_BUFFERED_BYTES);
        } else {
            request.setAttribute(BODY_ATTRIBUTE, new String(body, StandardCharsets.UTF_8));
        }

        HttpServletRequest bufferedRequest = new BufferedBodyRequest(request, body);
        ContentCachingResponseWrapper cachingResponse = new ContentCachingResponseWrapper(response);

        try {
            chain.doFilter(bufferedRequest, cachingResponse);
        } finally {
            // Without this the client receives an empty body: the wrapper holds the bytes rather than
            // passing them through. In a finally block because an exception mid-handler still has a body
            // — the error envelope — that has to reach the client.
            cachingResponse.copyBodyToResponse();
        }
    }

    private static boolean shouldBuffer(HttpServletRequest request) {
        String key = request.getHeader(RequestContext.HEADER_IDEMPOTENCY_KEY);
        if (key == null || key.isBlank()) {
            return false;
        }
        if (!BUFFERED_METHODS.contains(request.getMethod().toUpperCase(Locale.ROOT))) {
            return false;
        }
        int length = request.getContentLength();
        // A negative length means "unknown" (chunked). Buffering it would mean reading an unbounded stream
        // to find out how big it is, so those are declined rather than guessed at.
        return length >= 0 && length <= MAX_BUFFERED_BYTES;
    }

    /**
     * Serves a request body from a byte array, as many times as it is asked for.
     *
     * <p>Needed because the handler reads the body after the interceptor has already read it.
     */
    private static final class BufferedBodyRequest extends HttpServletRequestWrapper {

        private final byte[] body;

        private BufferedBodyRequest(HttpServletRequest request, byte[] body) {
            super(request);
            this.body = body;
        }

        @Override
        public ServletInputStream getInputStream() {
            ByteArrayInputStream source = new ByteArrayInputStream(body);
            return new ServletInputStream() {
                @Override
                public boolean isFinished() {
                    return source.available() == 0;
                }

                @Override
                public boolean isReady() {
                    return true;
                }

                @Override
                public void setReadListener(ReadListener readListener) {
                    // Async reads are not used by this application; the body is already in memory, so
                    // there is nothing to notify about.
                    throw new UnsupportedOperationException("Async body reads are not supported");
                }

                @Override
                public int read() {
                    return source.read();
                }

                @Override
                public int read(byte @NonNull [] target, int offset, int length) {
                    return source.read(target, offset, length);
                }
            };
        }

        @Override
        public java.io.BufferedReader getReader() {
            return new java.io.BufferedReader(
                    new java.io.InputStreamReader(getInputStream(), StandardCharsets.UTF_8));
        }
    }
}
