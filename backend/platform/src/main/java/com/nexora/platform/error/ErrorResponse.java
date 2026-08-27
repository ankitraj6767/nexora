package com.nexora.platform.error;

import com.fasterxml.jackson.annotation.JsonInclude;

import java.util.List;
import java.util.Map;

/**
 * The one and only error body shape Nexora returns.
 *
 * <pre>
 * {
 *   "error": {
 *     "code": "POST_NOT_FOUND",
 *     "message": "This post is no longer available.",
 *     "requestId": "01K3XQ9M4T7VJ2C8ZR5N",
 *     "details": [ { "field": "audience", "code": "INVALID_ENUM", "message": "..." } ],
 *     "meta": { "retryAfterSeconds": 47 }
 *   }
 * }
 * </pre>
 *
 * <p>Canonical shape: {@code docs/architecture/CANONICAL_DECISIONS.md} §7.
 * {@code ErrorEnvelopeContractTest} walks every {@link ErrorCode} and asserts the serialised body
 * contains no field outside this record — in particular no stack trace, no exception class name, and
 * no dependency name.
 */
public record ErrorResponse(@JsonInclude(JsonInclude.Include.NON_NULL) Body error) {

    public static ErrorResponse of(ErrorCode code, String message, String requestId) {
        return new ErrorResponse(new Body(code.name(), message, requestId, null, null));
    }

    public static ErrorResponse of(ErrorCode code,
                                   String message,
                                   String requestId,
                                   List<NexoraException.FieldError> details,
                                   Map<String, Object> meta) {
        return new ErrorResponse(new Body(
                code.name(),
                message,
                requestId,
                details == null || details.isEmpty() ? null : details,
                meta == null || meta.isEmpty() ? null : meta));
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Body(
            String code,
            String message,
            String requestId,
            List<NexoraException.FieldError> details,
            Map<String, Object> meta) {
    }
}
