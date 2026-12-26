import '../theme/brand.dart';

/// A failed API call, carrying the server's own error code and message.
///
/// The shape mirrors `ProblemMapper` on the server: `{ error: { code, message, requestId } }`. The
/// [message] is written by the server for exactly this purpose — uniform for unknown accounts and
/// wrong passwords, so it cannot be used to enumerate — and is safe to show to the user directly.
class ApiException implements Exception {
  ApiException({
    required this.status,
    required this.code,
    required this.message,
    this.requestId,
    this.details,
  });

  /// HTTP status. 0 means no confirmed response (network failure, timeout or retired request).
  final int status;
  final String code;
  final String message;
  final String? requestId;

  /// `error.details` as sent: a list of `{field, code, message}` for a validation failure, otherwise
  /// whatever the code documents. Null when absent.
  final Object? details;

  /// The server's message for one field of a `VALIDATION_FAILED`, if it named that field.
  String? fieldMessage(String field) {
    final list = details;
    if (list is! List) return null;
    for (final entry in list) {
      if (entry is Map && entry['field'] == field) return entry['message'] as String?;
    }
    return null;
  }

  /// The server's machine code for one field of a `VALIDATION_FAILED` (e.g. `TOO_LONG`), if it named that
  /// field. What a client maps to its own localised copy; [fieldMessage] is the server's English.
  String? fieldCode(String field) {
    final list = details;
    if (list is! List) return null;
    for (final entry in list) {
      if (entry is Map && entry['field'] == field) return entry['code'] as String?;
    }
    return null;
  }

  /// A sensitive action needs the second factor re-asserted first (`POST /auth/step-up`).
  bool get needsStepUp => code == 'STEP_UP_REQUIRED';

  /// The user should be sent to sign in rather than shown an error.
  bool get isUnauthenticated => status == 401;

  /// Authenticated but not permitted. A distinct remedy from [isUnauthenticated]: ask for the role,
  /// do not loop through sign-in.
  bool get isForbidden => status == 403;

  bool get isNotFound => status == 404;

  /// No confirmed HTTP response. This is not proof a write never reached the server.
  bool get isNetwork => status == 0;

  factory ApiException.network() => ApiException(
        status: 0,
        code: 'NETWORK',
        message: 'We could not reach ${Brand.name}. Check your connection and try again.',
      );

  @override
  String toString() => 'ApiException($status $code: $message)';
}
