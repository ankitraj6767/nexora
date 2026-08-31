import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// A held token pair. Deliberately stricter than the API's optional-everywhere shape: both values are
/// non-null, so a caller that has a [TokenPair] has proven it has real tokens rather than the string
/// "null" written into storage — the mobile equivalent of the web app's `toSessionTokens` guard.
class TokenPair {
  const TokenPair({required this.accessToken, required this.refreshToken});

  final String accessToken;
  final String refreshToken;
}

/// Persists the session tokens in the platform secure store (Keychain on iOS, Keystore-backed
/// encrypted preferences on Android).
///
/// This is the mobile counterpart of the web app's httpOnly cookie: the credential is held somewhere
/// that survives a restart but is not readable by ordinary app storage inspection on a compromised
/// device. Plain `shared_preferences` would be the wrong choice for a refresh token, which is a
/// long-lived, replayable credential.
class TokenStore {
  TokenStore([FlutterSecureStorage? storage])
      : _storage = storage ??
            const FlutterSecureStorage(
              aOptions: AndroidOptions(encryptedSharedPreferences: true),
            );

  final FlutterSecureStorage _storage;

  static const _accessKey = 'nx_access_token';
  static const _refreshKey = 'nx_refresh_token';

  Future<TokenPair?> read() async {
    final access = await _storage.read(key: _accessKey);
    final refresh = await _storage.read(key: _refreshKey);
    if (access == null || access.isEmpty || refresh == null || refresh.isEmpty) {
      return null;
    }
    return TokenPair(accessToken: access, refreshToken: refresh);
  }

  Future<void> write(TokenPair tokens) async {
    // Refuse to persist an empty token rather than storing junk that reads back as a valid-looking
    // session. Same guard the web app's setSession makes.
    if (tokens.accessToken.isEmpty || tokens.refreshToken.isEmpty) {
      throw ArgumentError('Refusing to persist an empty token.');
    }
    await _storage.write(key: _accessKey, value: tokens.accessToken);
    await _storage.write(key: _refreshKey, value: tokens.refreshToken);
  }

  Future<void> clear() async {
    await _storage.delete(key: _accessKey);
    await _storage.delete(key: _refreshKey);
  }
}
