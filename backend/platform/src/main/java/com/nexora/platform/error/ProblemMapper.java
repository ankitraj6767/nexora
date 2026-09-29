package com.nexora.platform.error;

import com.fasterxml.jackson.databind.exc.InvalidFormatException;
import com.fasterxml.jackson.databind.exc.UnrecognizedPropertyException;
import com.nexora.platform.web.RequestContext;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.ConstraintViolationException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.MessageSource;
import org.springframework.context.i18n.LocaleContextHolder;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.AuthenticationException;
import org.springframework.validation.BindException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.servlet.NoHandlerFoundException;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.TimeoutException;

/**
 * Translates every exception into the canonical error envelope.
 *
 * <p>Three properties this class exists to guarantee:
 *
 * <ol>
 *   <li><b>One shape, always.</b> No handler anywhere else may write an error body. Everything —
 *       including framework exceptions and anything unexpected — lands here.</li>
 *   <li><b>Nothing internal escapes.</b> A 5xx body carries only code, message and requestId. The
 *       exception message, class name, SQL text and dependency names go to the log, keyed by the same
 *       requestId, and never to the client.</li>
 *   <li><b>Correct logging level.</b> An expected client error is not an {@code ERROR}. Only
 *       unhandled and dependency failures are, which keeps the error-rate metric meaningful
 *       (see {@code docs/operations/OBSERVABILITY.md} §2).</li>
 * </ol>
 */
@RestControllerAdvice
public class ProblemMapper {

    private static final Logger log = LoggerFactory.getLogger(ProblemMapper.class);

    private final MessageSource messageSource;

    public ProblemMapper(MessageSource messageSource) {
        this.messageSource = messageSource;
    }

    // ------------------------------------------------------------------ deliberate errors

    @ExceptionHandler(NexoraException.class)
    public ResponseEntity<ErrorResponse> handleNexora(NexoraException ex, HttpServletRequest request) {
        ErrorCode code = ex.code();

        if (code.isServerError()) {
            log.error("Handled server error code={} route={} {}",
                    code, route(request), ex.getMessage(), ex);
            // Deliberately drop details and meta: a 5xx must not leak internals.
            return respond(code, localise(code, ex.getMessage()), List.of(), Map.of());
        }

        // Expected client errors are WARN at most, and DEBUG for the very common ones, so that the
        // ERROR rate stays a signal rather than noise.
        if (code.status().is4xxClientError() && code.status() != HttpStatus.TOO_MANY_REQUESTS) {
            log.debug("Client error code={} route={} detailCount={}",
                    code, route(request), ex.details().size());
        } else {
            log.warn("Client error code={} route={}", code, route(request));
        }

        return respond(code, localise(code, ex.getMessage()), ex.details(), ex.meta());
    }

    // ------------------------------------------------------------------ validation

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ErrorResponse> handleBodyValidation(MethodArgumentNotValidException ex) {
        return respond(ErrorCode.VALIDATION_FAILED,
                localise(ErrorCode.VALIDATION_FAILED, null),
                fieldErrors(ex),
                Map.of());
    }

    @ExceptionHandler(BindException.class)
    public ResponseEntity<ErrorResponse> handleBind(BindException ex) {
        return respond(ErrorCode.VALIDATION_FAILED,
                localise(ErrorCode.VALIDATION_FAILED, null),
                fieldErrors(ex),
                Map.of());
    }

    @ExceptionHandler(ConstraintViolationException.class)
    public ResponseEntity<ErrorResponse> handleConstraintViolation(ConstraintViolationException ex) {
        List<NexoraException.FieldError> details = ex.getConstraintViolations().stream()
                .map(v -> new NexoraException.FieldError(
                        lastPathNode(v.getPropertyPath().toString()),
                        "CONSTRAINT_VIOLATION",
                        v.getMessage()))
                .toList();
        return respond(ErrorCode.VALIDATION_FAILED,
                localise(ErrorCode.VALIDATION_FAILED, null), details, Map.of());
    }

    @ExceptionHandler(MissingServletRequestParameterException.class)
    public ResponseEntity<ErrorResponse> handleMissingParam(MissingServletRequestParameterException ex) {
        return respond(ErrorCode.VALIDATION_FAILED,
                localise(ErrorCode.VALIDATION_FAILED, null),
                List.of(new NexoraException.FieldError(ex.getParameterName(), "REQUIRED",
                        "This value is required.")),
                Map.of());
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<ErrorResponse> handleTypeMismatch(MethodArgumentTypeMismatchException ex) {
        return respond(ErrorCode.VALIDATION_FAILED,
                localise(ErrorCode.VALIDATION_FAILED, null),
                List.of(new NexoraException.FieldError(ex.getName(), "INVALID_TYPE",
                        "This value isn't in the expected format.")),
                Map.of());
    }

    /**
     * Malformed JSON, and — importantly — unknown properties.
     *
     * <p>{@code FAIL_ON_UNKNOWN_PROPERTIES} is on globally, so a payload carrying {@code role} or any
     * other field the request record does not declare is rejected here rather than silently ignored.
     * That is the privilege-escalation defence described in {@code THREAT_MODEL.md} T-05.
     */
    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<ErrorResponse> handleUnreadable(HttpMessageNotReadableException ex) {
        Throwable cause = ex.getCause();

        if (cause instanceof UnrecognizedPropertyException unrecognised) {
            log.warn("Rejected unknown request property: {}", unrecognised.getPropertyName());
            return respond(ErrorCode.UNKNOWN_FIELD,
                    localise(ErrorCode.UNKNOWN_FIELD, null),
                    List.of(new NexoraException.FieldError(
                            unrecognised.getPropertyName(), "UNKNOWN_FIELD",
                            "This field isn't accepted.")),
                    Map.of());
        }

        if (cause instanceof InvalidFormatException invalid) {
            String field = invalid.getPath().isEmpty()
                    ? "body"
                    : invalid.getPath().get(invalid.getPath().size() - 1).getFieldName();
            String detailCode = invalid.getTargetType() != null && invalid.getTargetType().isEnum()
                    ? "INVALID_ENUM"
                    : "INVALID_FORMAT";
            return respond(ErrorCode.VALIDATION_FAILED,
                    localise(ErrorCode.VALIDATION_FAILED, null),
                    List.of(new NexoraException.FieldError(field, detailCode,
                            "This value isn't one we accept.")),
                    Map.of());
        }

        return respond(ErrorCode.MALFORMED_REQUEST,
                localise(ErrorCode.MALFORMED_REQUEST, null), List.of(), Map.of());
    }

    // ------------------------------------------------------------------ security

    @ExceptionHandler(AuthenticationException.class)
    public ResponseEntity<ErrorResponse> handleAuthentication(AuthenticationException ex) {
        log.debug("Authentication failed: {}", ex.getClass().getSimpleName());
        return respond(ErrorCode.UNAUTHENTICATED,
                localise(ErrorCode.UNAUTHENTICATED, null), List.of(), Map.of());
    }

    @ExceptionHandler(AccessDeniedException.class)
    public ResponseEntity<ErrorResponse> handleAccessDenied(AccessDeniedException ex) {
        // Reaching here means an authorization decision denied without choosing a privacy-shaped
        // response. Guards return DENY_NOT_FOUND explicitly when existence is private, so a bare
        // AccessDeniedException is correctly a 403.
        log.debug("Access denied: {}", ex.getMessage());
        return respond(ErrorCode.FORBIDDEN, localise(ErrorCode.FORBIDDEN, null), List.of(), Map.of());
    }

    // ------------------------------------------------------------------ HTTP plumbing

    @ExceptionHandler(NoHandlerFoundException.class)
    public ResponseEntity<ErrorResponse> handleNoHandler(NoHandlerFoundException ex) {
        return respond(ErrorCode.NOT_FOUND, localise(ErrorCode.NOT_FOUND, null), List.of(), Map.of());
    }

    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    public ResponseEntity<ErrorResponse> handleMethodNotSupported(HttpRequestMethodNotSupportedException ex) {
        return respond(ErrorCode.NOT_FOUND, localise(ErrorCode.NOT_FOUND, null), List.of(), Map.of());
    }

    @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
    public ResponseEntity<ErrorResponse> handleMediaType(HttpMediaTypeNotSupportedException ex) {
        return respond(ErrorCode.UNSUPPORTED_MEDIA_TYPE,
                localise(ErrorCode.UNSUPPORTED_MEDIA_TYPE, null), List.of(), Map.of());
    }

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    public ResponseEntity<ErrorResponse> handleTooLarge(MaxUploadSizeExceededException ex) {
        return respond(ErrorCode.PAYLOAD_TOO_LARGE,
                localise(ErrorCode.PAYLOAD_TOO_LARGE, null), List.of(), Map.of());
    }

    // ------------------------------------------------------------------ persistence

    @ExceptionHandler(DataIntegrityViolationException.class)
    public ResponseEntity<ErrorResponse> handleIntegrity(DataIntegrityViolationException ex,
                                                         HttpServletRequest request) {
        // The constraint name may reveal schema detail, so it is logged and never returned.
        log.warn("Data integrity violation route={}: {}", route(request), rootMessage(ex));
        return respond(ErrorCode.CONFLICT, localise(ErrorCode.CONFLICT, null), List.of(), Map.of());
    }

    @ExceptionHandler(OptimisticLockingFailureException.class)
    public ResponseEntity<ErrorResponse> handleOptimisticLock(OptimisticLockingFailureException ex) {
        return respond(ErrorCode.CONFLICT, localise(ErrorCode.CONFLICT, null), List.of(), Map.of());
    }

    /**
     * The database is unreachable, out of connections, timing out a query, or deadlocked: a dependency failure, not
     * a bug, so {@code 503} with {@code Retry-After} rather than a {@code 500} (brief §50, {@code SYSTEM_ARCHITECTURE.md}
     * degradation table). A search route answers {@code SEARCH_UNAVAILABLE}, which clients render as "search is
     * unavailable, everything else works" ({@code RUNBOOKS.md} RB-33).
     *
     * <p>{@link DataIntegrityViolationException} and {@link OptimisticLockingFailureException} keep their own,
     * more specific handlers above: those are conflicts the caller caused, not an outage.
     */
    @ExceptionHandler({DataAccessResourceFailureException.class, TransientDataAccessException.class})
    public ResponseEntity<ErrorResponse> handleDatabaseUnavailable(DataAccessException ex,
                                                                   HttpServletRequest request) {
        log.error("Database unavailable route={} type={}", route(request), ex.getClass().getName(), ex);
        ErrorCode code = isSearchRoute(request) ? ErrorCode.SEARCH_UNAVAILABLE : ErrorCode.DEPENDENCY_UNAVAILABLE;
        return respond(code, localise(code, null), List.of(), Map.of("retryAfterSeconds", 5));
    }

    /**
     * {@code /api/v1/search/**} and the module-owned searches ({@code /communities/search}, {@code /pages/search},
     * {@code /events/search}). Package-private for the test.
     */
    static boolean isSearchRoute(HttpServletRequest request) {
        if (request == null || request.getRequestURI() == null) {
            return false;
        }
        String path = request.getRequestURI();
        return path.startsWith("/api/v1/search/") || path.equals("/api/v1/search") || path.endsWith("/search");
    }

    /**
     * A write refused because its cache eviction could not be confirmed ({@code CachePort#evict} fails loud, and the
     * caller let it roll the change back). The cache is a dependency and it is down: {@code 503} with
     * {@code Retry-After}, the same as the database, not a {@code 500} that reads as a bug.
     */
    @ExceptionHandler(com.nexora.platform.cache.CachePort.CacheEvictionFailedException.class)
    public ResponseEntity<ErrorResponse> handleCacheEvictionFailed(
            com.nexora.platform.cache.CachePort.CacheEvictionFailedException ex, HttpServletRequest request) {
        log.error("Cache eviction failed; write refused route={}", route(request), ex);
        return respond(ErrorCode.DEPENDENCY_UNAVAILABLE,
                localise(ErrorCode.DEPENDENCY_UNAVAILABLE, null), List.of(),
                Map.of("retryAfterSeconds", 5));
    }

    @ExceptionHandler(TimeoutException.class)
    public ResponseEntity<ErrorResponse> handleTimeout(TimeoutException ex, HttpServletRequest request) {
        log.error("Timeout route={}", route(request), ex);
        return respond(ErrorCode.DEPENDENCY_UNAVAILABLE,
                localise(ErrorCode.DEPENDENCY_UNAVAILABLE, null), List.of(),
                Map.of("retryAfterSeconds", 5));
    }

    // ------------------------------------------------------------------ last resort

    @ExceptionHandler(Throwable.class)
    public ResponseEntity<ErrorResponse> handleUnexpected(Throwable ex, HttpServletRequest request) {
        // The only place an unexpected throwable is logged, with full context, exactly once.
        log.error("Unhandled exception route={} type={}",
                route(request), ex.getClass().getName(), ex);
        return respond(ErrorCode.INTERNAL_ERROR,
                localise(ErrorCode.INTERNAL_ERROR, null), List.of(), Map.of());
    }

    // ------------------------------------------------------------------ helpers

    private ResponseEntity<ErrorResponse> respond(ErrorCode code,
                                                  String message,
                                                  List<NexoraException.FieldError> details,
                                                  Map<String, Object> meta) {
        HttpHeaders headers = new HttpHeaders();
        headers.add("Cache-Control", "private, no-store");

        Object retryAfter = meta.get("retryAfterSeconds");
        if (retryAfter != null) {
            headers.add(HttpHeaders.RETRY_AFTER, String.valueOf(retryAfter));
        }

        return ResponseEntity.status(code.status())
                .headers(headers)
                .body(ErrorResponse.of(code, message, RequestContext.requestId(), details, meta));
    }

    private String localise(ErrorCode code, String fallback) {
        String resolved = messageSource.getMessage(
                code.messageKey(), null, null, LocaleContextHolder.getLocale());
        if (resolved != null) {
            return resolved;
        }
        // A caller-supplied message is used only when it is a deliberate, user-safe override.
        return fallback != null && !fallback.isBlank() ? fallback : code.defaultMessage();
    }

    private static List<NexoraException.FieldError> fieldErrors(BindException ex) {
        List<NexoraException.FieldError> out = new ArrayList<>();
        ex.getBindingResult().getFieldErrors().forEach(fe -> out.add(new NexoraException.FieldError(
                fe.getField(),
                Objects.toString(fe.getCode(), "INVALID"),
                fe.getDefaultMessage())));
        ex.getBindingResult().getGlobalErrors().forEach(ge -> out.add(new NexoraException.FieldError(
                ge.getObjectName(),
                Objects.toString(ge.getCode(), "INVALID"),
                ge.getDefaultMessage())));
        return out;
    }

    private static String lastPathNode(String path) {
        int idx = path.lastIndexOf('.');
        return idx >= 0 && idx < path.length() - 1 ? path.substring(idx + 1) : path;
    }

    private static String route(HttpServletRequest request) {
        return request == null ? "unknown" : request.getMethod() + " " + request.getRequestURI();
    }

    private static String rootMessage(Throwable ex) {
        Throwable root = ex;
        while (root.getCause() != null && root.getCause() != root) {
            root = root.getCause();
        }
        return root.getMessage();
    }
}
