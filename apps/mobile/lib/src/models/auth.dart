import '../core/token_store.dart';

/// The result of a password step — the API's `LoginResponse`.
///
/// Exactly one of [tokens] or [mfaTicket] is populated; [status] says which, so the UI branches on a
/// documented string rather than on which field happens to be null.
class LoginResult {
  const LoginResult({
    required this.status,
    this.tokens,
    this.mfaTicket,
    this.methods = const [],
    this.reactivated = false,
  });

  final String status; // AUTHENTICATED | MFA_REQUIRED
  final TokenPair? tokens;
  final String? mfaTicket;
  final List<String> methods;
  final bool reactivated;

  bool get needsMfa => status == 'MFA_REQUIRED';

  factory LoginResult.fromJson(Map<String, dynamic> json) {
    final rawTokens = json['tokens'] as Map<String, dynamic>?;
    final rawMfa = json['mfa'] as Map<String, dynamic>?;
    return LoginResult(
      status: json['status'] as String? ?? 'AUTHENTICATED',
      tokens: rawTokens == null ? null : _tokensFrom(rawTokens),
      mfaTicket: rawMfa?['mfaTicket'] as String?,
      methods: (rawMfa?['methods'] as List<dynamic>? ?? const [])
          .whereType<String>()
          .toList(growable: false),
      reactivated: json['reactivated'] as bool? ?? false,
    );
  }
}

/// Narrows a token envelope to a usable pair, or null when either value is missing. The one place the
/// optional-to-required step happens, matching the web app's `toSessionTokens`.
TokenPair? _tokensFrom(Map<String, dynamic> json) {
  final access = json['accessToken'] as String?;
  final refresh = json['refreshToken'] as String?;
  if (access == null || access.isEmpty || refresh == null || refresh.isEmpty) {
    return null;
  }
  return TokenPair(accessToken: access, refreshToken: refresh);
}

/// A verification acknowledgement — the API's `VerificationPendingResponse`.
class VerificationPending {
  const VerificationPending({required this.destinationHint, required this.channel});

  final String destinationHint;
  final String channel;

  factory VerificationPending.fromJson(Map<String, dynamic> json) => VerificationPending(
        destinationHint: json['destinationHint'] as String? ?? '',
        channel: json['channel'] as String? ?? 'email',
      );
}
