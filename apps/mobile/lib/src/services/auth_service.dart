import '../core/api_client.dart';
import '../core/token_store.dart';
import '../models/auth.dart';

/// Wraps the authentication endpoints. Returns typed results; the [SessionController] decides what to
/// do with the tokens (persist them, fetch the profile, notify listeners).
class AuthService {
  AuthService(this._api);

  final NexoraApiClient _api;

  /// Registers an account. Returns the uniform pending acknowledgement — identical whether the address
  /// was free or already taken, so it reveals nothing.
  Future<VerificationPending> register({
    required String handle,
    required String displayName,
    required String email,
    required String password,
    required DateTime birthDate,
  }) async {
    final json = await _api.post('/api/v1/auth/register', anonymous: true, body: {
      'handle': handle,
      'displayName': displayName,
      'email': email,
      'password': password,
      // The API wants a plain ISO date (YYYY-MM-DD), not an instant.
      'birthDate': _isoDate(birthDate),
    });
    return VerificationPending.fromJson(json as Map<String, dynamic>);
  }

  /// Confirms the emailed code. On success the server issues a session immediately, so this returns a
  /// token pair rather than bouncing back to sign-in.
  Future<TokenPair> verifyEmail({required String email, required String code}) async {
    final json = await _api.post('/api/v1/auth/verify-email', anonymous: true, body: {
      'email': email,
      'code': code,
    });
    return _requireTokens(json as Map<String, dynamic>);
  }

  Future<void> resendVerification(String email) async {
    await _api.post('/api/v1/auth/resend-verification', anonymous: true, body: {'email': email});
  }

  /// The password step. May return an MFA challenge instead of tokens.
  Future<LoginResult> login({required String identifier, required String password}) async {
    final json = await _api.post('/api/v1/auth/login', anonymous: true, body: {
      'identifier': identifier,
      'password': password,
    });
    return LoginResult.fromJson(json as Map<String, dynamic>);
  }

  /// Completes the second-factor step against the ticket from [login].
  Future<LoginResult> completeMfa({required String mfaTicket, required String code}) async {
    final json = await _api.post('/api/v1/auth/mfa', anonymous: true, body: {
      'mfaTicket': mfaTicket,
      'code': code,
    });
    return LoginResult.fromJson(json as Map<String, dynamic>);
  }

  /// Starts a password reset. The response is uniform for known and unknown addresses.
  Future<void> forgotPassword(String email) async {
    await _api.post('/api/v1/auth/password/forgot', anonymous: true, body: {'email': email});
  }

  /// Completes a password reset with the emailed token.
  ///
  /// Anonymous: the whole point of the flow is that the caller cannot sign in. The server invalidates
  /// every existing session on success, so the app returns to sign-in rather than adopting a session
  /// here — a reset that left other devices signed in would not be a reset.
  Future<void> resetPassword({required String token, required String newPassword}) async {
    await _api.post('/api/v1/auth/password/reset', anonymous: true, body: {
      'token': token,
      'newPassword': newPassword,
    });
  }

  /// Revokes the current session server-side. The caller clears local tokens after.
  Future<void> logout() async {
    await _api.post('/api/v1/auth/logout');
  }

  TokenPair _requireTokens(Map<String, dynamic> json) {
    final access = json['accessToken'] as String?;
    final refresh = json['refreshToken'] as String?;
    if (access == null || access.isEmpty || refresh == null || refresh.isEmpty) {
      throw StateError('Auth response did not carry a usable token pair.');
    }
    return TokenPair(accessToken: access, refreshToken: refresh);
  }

  String _isoDate(DateTime date) {
    final y = date.year.toString().padLeft(4, '0');
    final m = date.month.toString().padLeft(2, '0');
    final d = date.day.toString().padLeft(2, '0');
    return '$y-$m-$d';
  }
}
