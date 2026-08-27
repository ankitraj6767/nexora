package com.nexora.platform.error;

import java.util.List;
import java.util.Map;

/**
 * Base class for every error Nexora raises deliberately.
 *
 * <p>Carries an {@link ErrorCode} (which determines the HTTP status), optional field-level
 * {@link FieldError} details, and optional non-sensitive metadata that the client may act on —
 * a retry delay, an upgrade URL, a restriction expiry.
 *
 * <p><b>Never</b> put internal detail in {@code message} or {@code meta}. Both are serialised to the
 * client. Internal context belongs in the log line, which carries the same {@code requestId}.
 */
public class NexoraException extends RuntimeException {

    private final ErrorCode code;
    private final List<FieldError> details;
    private final Map<String, Object> meta;

    public NexoraException(ErrorCode code) {
        this(code, code.defaultMessage(), List.of(), Map.of(), null);
    }

    public NexoraException(ErrorCode code, String message) {
        this(code, message, List.of(), Map.of(), null);
    }

    public NexoraException(ErrorCode code, String message, Throwable cause) {
        this(code, message, List.of(), Map.of(), cause);
    }

    public NexoraException(ErrorCode code,
                           String message,
                           List<FieldError> details,
                           Map<String, Object> meta,
                           Throwable cause) {
        super(message == null ? code.defaultMessage() : message, cause);
        this.code = code;
        this.details = details == null ? List.of() : List.copyOf(details);
        this.meta = meta == null ? Map.of() : Map.copyOf(meta);
    }

    public ErrorCode code() {
        return code;
    }

    public List<FieldError> details() {
        return details;
    }

    public Map<String, Object> meta() {
        return meta;
    }

    /**
     * Suppresses stack-trace capture for expected errors.
     *
     * <p>A {@code 404} on a private post is a normal outcome that can happen thousands of times a
     * second. Filling in a stack trace for each one is pure cost. Server errors keep their trace
     * because we need it in the log.
     */
    @Override
    public synchronized Throwable fillInStackTrace() {
        return code != null && code.isServerError() ? super.fillInStackTrace() : this;
    }

    // ------------------------------------------------------------------ factories

    public static NexoraException notFound(ErrorCode code) {
        return new NexoraException(code);
    }

    public static NexoraException forbidden(ErrorCode code) {
        return new NexoraException(code);
    }

    public static NexoraException conflict(ErrorCode code) {
        return new NexoraException(code);
    }

    public static NexoraException validation(List<FieldError> fieldErrors) {
        return new NexoraException(ErrorCode.VALIDATION_FAILED,
                ErrorCode.VALIDATION_FAILED.defaultMessage(), fieldErrors, Map.of(), null);
    }

    public static NexoraException validation(String field, String fieldCode, String message) {
        return validation(List.of(new FieldError(field, fieldCode, message)));
    }

    public static NexoraException rateLimited(long retryAfterSeconds) {
        return new NexoraException(ErrorCode.RATE_LIMITED,
                ErrorCode.RATE_LIMITED.defaultMessage(),
                List.of(),
                Map.of("retryAfterSeconds", retryAfterSeconds),
                null);
    }

    public static NexoraException notImplemented(String what) {
        return new NexoraException(ErrorCode.NOT_IMPLEMENTED,
                ErrorCode.NOT_IMPLEMENTED.defaultMessage(),
                List.of(),
                Map.of("capability", what),
                null);
    }

    /** A single field-level problem. {@code code} is stable; {@code message} is presentable. */
    public record FieldError(String field, String code, String message) {
    }
}
