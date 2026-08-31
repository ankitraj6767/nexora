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
  });

  /// HTTP status. 0 means the request never reached the server (network failure, timeout).
  final int status;
  final String code;
  final String message;
  final String? requestId;

  /// The user should be sent to sign in rather than shown an error.
  bool get isUnauthenticated => status == 401;

  /// Authenticated but not permitted. A distinct remedy from [isUnauthenticated]: ask for the role,
  /// do not loop through sign-in.
  bool get isForbidden => status == 403;

  bool get isNotFound => status == 404;

  /// The request never reached the server. Distinct from a 5xx, which did.
  bool get isNetwork => status == 0;

  factory ApiException.network() => ApiException(
        status: 0,
        code: 'NETWORK',
        message: 'We could not reach Nexora. Check your connection and try again.',
      );

  @override
  String toString() => 'ApiException($status $code: $message)';
}
