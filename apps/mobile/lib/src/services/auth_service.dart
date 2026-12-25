import '../core/api_client.dart';
import '../core/api_exception.dart';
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
    String? inviteToken,
  }) async {
    final json = await _api.post('/api/v1/auth/register', anonymous: true, body: {
      'handle': handle,
      'displayName': displayName,
      'email': email,
      'password': password,
      // The API wants a plain ISO date (YYYY-MM-DD), not an instant.
      'birthDate': _isoDate(birthDate),
      // From the invite link the app was opened with. A dead token is ignored by the server, never
      // refused, so it cannot cost somebody their sign-up.
      if (inviteToken != null && inviteToken.isNotEmpty) 'inviteToken': inviteToken,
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

  // ------------------------------------------------------------------ phone-first registration

  /// Texts a registration code to [phoneE164] (`POST /auth/register/phone/start`, 202). The server
  /// normalises spaces and a leading `00`, and answers identically whether or not the number is already on
  /// an account — a taken number is simply texted nothing — so the caller always moves on to the code.
  Future<VerificationPending> startPhoneRegistration({required String phoneE164, String? locale}) async {
    final json = await _api.post('/api/v1/auth/register/phone/start', anonymous: true, body: {
      'phoneE164': phoneE164,
      if (locale != null && locale.isNotEmpty) 'locale': locale,
    });
    return VerificationPending.fromJson(json as Map<String, dynamic>);
  }

  /// Redeems the texted code and creates the account (`POST /auth/register/phone/verify`). The number is
  /// proven by the code, so the server signs the new account straight in with the same token response as
  /// [verifyEmail], and completes an invite here rather than at a later verification step.
  ///
  /// [password] is optional: without one the account signs in by texted code and can set a password later
  /// through [forgotPasswordByPhone]. [country] is ISO-3166 alpha-2 and required — it decides the privacy
  /// region, as it does for email registration.
  Future<TokenPair> verifyPhoneRegistration({
    required String phone,
    required String code,
    required String handle,
    required String displayName,
    String? password,
    required DateTime birthDate,
    required String country,
    String? locale,
    String? timezone,
    String? inviteToken,
  }) async {
    final json = await _api.post('/api/v1/auth/register/phone/verify', anonymous: true, body: {
      'phone': phone,
      'code': code,
      'handle': handle,
      'displayName': displayName,
      if (password != null && password.isNotEmpty) 'password': password,
      'birthDate': _isoDate(birthDate),
      'country': country,
      if (locale != null && locale.isNotEmpty) 'locale': locale,
      if (timezone != null && timezone.isNotEmpty) 'timezone': timezone,
      // As for email registration: a dead token is ignored by the server, never refused.
      if (inviteToken != null && inviteToken.isNotEmpty) 'inviteToken': inviteToken,
    });
    return _requireTokens(json as Map<String, dynamic>);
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

  /// Options for the platform passkey sheet during the second-factor step
  /// (`POST /auth/webauthn/assertion/options`): `{challenge, rpId, timeoutMs, allowCredentials: [{id,
  /// transports}], userVerification}`. The challenge is bound to [mfaTicket], so there is no separate id.
  Future<Map<String, dynamic>> passkeyAssertionOptions(String mfaTicket) async {
    final json = await _api.post('/api/v1/auth/webauthn/assertion/options',
        anonymous: true, body: {'mfaTicket': mfaTicket});
    return json as Map<String, dynamic>;
  }

  /// Completes the passkey factor (`POST /auth/webauthn/assertion`). [responseJson] is the authenticator's
  /// `PublicKeyCredential` in its standard JSON form, passed through whole. Always `AUTHENTICATED`, the
  /// same shape as [completeMfa].
  Future<LoginResult> completePasskeyAssertion({
    required String mfaTicket,
    required String responseJson,
  }) async {
    final json = await _api.post('/api/v1/auth/webauthn/assertion', anonymous: true, body: {
      'mfaTicket': mfaTicket,
      'response': responseJson,
    });
    return LoginResult.fromJson(json as Map<String, dynamic>);
  }

  /// Options for a passwordless passkey sign-in (`POST /auth/webauthn/login/options`): the same shape as
  /// [passkeyAssertionOptions], with an empty `allowCredentials` and `userVerification: required`. Takes no
  /// input — nobody is identified yet — and the challenge is single-use and bound to this device's id.
  Future<Map<String, dynamic>> passkeyLoginOptions() async {
    final json = await _api.post('/api/v1/auth/webauthn/login/options', anonymous: true);
    return json as Map<String, dynamic>;
  }

  /// Completes a passwordless passkey sign-in (`POST /auth/webauthn/login`). The same [LoginResult] as
  /// [login] — `AUTHENTICATED` with `amr ["webauthn"]` today — and every refusal of the passkey itself is
  /// the one `PASSKEY_NOT_ACCEPTED`.
  Future<LoginResult> completePasskeyLogin(String responseJson) async {
    final json = await _api.post('/api/v1/auth/webauthn/login', anonymous: true, body: {
      'response': responseJson,
    });
    return LoginResult.fromJson(json as Map<String, dynamic>);
  }

  /// Completes a sign-in held for new-device verification, with the code sent to the account's verified
  /// contact. `OTP_INVALID` leaves the ticket usable; `SESSION_REVOKED` means it is dead.
  Future<LoginResult> verifyDevice({required String deviceTicket, required String code}) async {
    final json = await _api.post('/api/v1/auth/login/device/verify', anonymous: true, body: {
      'deviceTicket': deviceTicket,
      'code': code,
    });
    return LoginResult.fromJson(json as Map<String, dynamic>);
  }

  /// Sends a fresh code on the same device ticket. Capped per ticket and metered per account server-side.
  Future<LoginResult> resendDeviceCode(String deviceTicket) async {
    final json = await _api.post('/api/v1/auth/login/device/resend',
        anonymous: true, body: {'deviceTicket': deviceTicket});
    return LoginResult.fromJson(json as Map<String, dynamic>);
  }

  // ------------------------------------------------------------------ phone sign-in

  /// Texts a sign-in code. The answer is identical whether or not the number is on an account, so the
  /// caller always moves on to the code step. Returns the server's notice for that step.
  Future<String?> requestPhoneSignIn(String phone) async {
    final json = await _api.post('/api/v1/auth/login/phone', anonymous: true, body: {'phone': phone});
    return json is Map<String, dynamic> ? json['notice'] as String? : null;
  }

  /// Redeems the texted code. A phone code is a first factor only: an account with an authenticator app
  /// still gets `MFA_REQUIRED`, completed with [completeMfa].
  Future<LoginResult> verifyPhoneSignIn({required String phone, required String code}) async {
    final json = await _api.post('/api/v1/auth/login/phone/verify', anonymous: true, body: {
      'phone': phone,
      'code': code,
    });
    return LoginResult.fromJson(json as Map<String, dynamic>);
  }

  // ------------------------------------------------------------------ Google / Apple

  /// A single-use nonce for the platform SDK. [provider] is `google` or `apple`.
  Future<String> oauthNonce(String provider) async {
    final json = await _api.post('/api/v1/auth/oauth/${Uri.encodeComponent(provider)}/nonce',
        anonymous: true);
    final nonce = (json as Map<String, dynamic>)['nonce'] as String?;
    if (nonce == null || nonce.isEmpty) throw StateError('The server did not issue a nonce.');
    return nonce;
  }

  /// Signs in with a provider-signed ID token carrying [nonce].
  ///
  /// Three outcomes: signed in, `MFA_REQUIRED` (finish with [completeMfa]), or `SIGNUP_REQUIRED` with a
  /// ticket for [completeOAuthSignup]. An email that already belongs to a Nexora account is never linked
  /// automatically: that is an `ApiException` with code `OAUTH_LINK_REQUIRED`.
  ///
  /// [name] is only ever sent by Apple, once, on the first authorisation — it is not in the token.
  Future<LoginResult> oauthSignIn({
    required String provider,
    required String idToken,
    required String nonce,
    String? name,
  }) async {
    final json = await _api.post('/api/v1/auth/oauth/${Uri.encodeComponent(provider)}/token',
        anonymous: true,
        body: {
          'idToken': idToken,
          'nonce': nonce,
          if (name != null && name.trim().isNotEmpty) 'name': name.trim(),
        });
    return LoginResult.fromJson(json as Map<String, dynamic>);
  }

  /// Creates the account a [OAuthSignup] ticket was issued for. The age gate runs here, as for a
  /// password signup.
  Future<LoginResult> completeOAuthSignup({
    required String ticket,
    required String handle,
    required String displayName,
    required DateTime birthDate,
    String? locale,
    String? timezone,
  }) async {
    final json = await _api.post('/api/v1/auth/oauth/signup', anonymous: true, body: {
      'ticket': ticket,
      'handle': handle,
      'displayName': displayName,
      'birthDate': _isoDate(birthDate),
      if (locale != null && locale.isNotEmpty) 'locale': locale,
      if (timezone != null && timezone.isNotEmpty) 'timezone': timezone,
    });
    return LoginResult.fromJson(json as Map<String, dynamic>);
  }

  /// Re-asserts a second factor for this session, opening the server's step-up window for sensitive
  /// changes. The window lives on the session server-side, so nothing is stored here.
  Future<void> stepUp(String code) async {
    var whole = false;
    final response = await _api.postExactSession('/api/v1/auth/step-up', expectedStatus: 200,
        body: {'code': code.replaceAll(RegExp(r'\s'), '')},
        onHeaders: (headers) {
          final type = headers['content-type'];
          whole = type != null && !type.contains(',') &&
              type.split(';').first.trim().toLowerCase() == 'application/json' &&
              !headers.containsKey('content-range');
        });
    if (!whole || response is! Map<String, dynamic> ||
        response['steppedUpAt'] is! String ||
        DateTime.tryParse(response['steppedUpAt'] as String) == null ||
        response['validForSeconds'] is! int || (response['validForSeconds'] as int) <= 0) {
      throw ApiException(status: 409, code: 'STEP_UP_UNCONFIRMED',
          message: 'The confirmation could not be verified. Please try again.');
    }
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

  /// Starts a password reset by text (`POST /auth/password/forgot/phone`, 202) — the recovery path for an
  /// account whose recovery channel is its number. Uniform for known and unknown numbers.
  Future<void> forgotPasswordByPhone(String phone, {String? locale}) async {
    await _api.post('/api/v1/auth/password/forgot/phone', anonymous: true, body: {
      'phone': phone,
      if (locale != null && locale.isNotEmpty) 'locale': locale,
    });
  }

  /// Completes a reset with the texted six-digit code (`POST /auth/password/reset/phone`, 204). Like
  /// [resetPassword], every session ends on success, so the caller returns to sign-in.
  Future<void> resetPasswordByPhone({
    required String phone,
    required String code,
    required String newPassword,
  }) async {
    await _api.post('/api/v1/auth/password/reset/phone', anonymous: true, body: {
      'phone': phone,
      'code': code,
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
